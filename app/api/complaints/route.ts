import { after } from "next/server";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { getAdminClient, HttpError } from "@/lib/server/supabase";
import { complaintSchema } from "@/lib/server/validation";
import { novaReklamacija, posalji, potvrdaReklamacije, type PodaciReklamacije } from "@/lib/server/mail";

export const runtime = "nodejs";

// Feedback 10.12.2026: reklamacija se prijavljuje direktno na sajtu. Prijava se
// prvo upisuje u bazu (evidencija), a mejlovi kupcu i prodavnici idu posle odgovora.
export async function POST(request: Request) {
  try {
    const body = await parseBody(request, complaintSchema, 8000);
    await rateLimit(request, "complaints", 5);
    const admin = getAdminClient();
    const row = {
      request_key: body.requestKey,
      full_name: body.fullName,
      email: body.email,
      phone: body.phone,
      order_reference: body.orderReference,
      purchase_date: body.purchaseDate,
      product: body.product,
      description: body.description,
      remedy: body.remedy ?? null,
    };
    let { data, error } = await admin.from("customer_complaints").insert(row).select("reference").single();
    if (error?.code === "23505") {
      // Isti obrazac poslat ponovo (dupli klik ili prekid mreže): vraćamo postojeći broj bez novih mejlova.
      const existing = await admin.from("customer_complaints").select("reference").eq("request_key", body.requestKey).maybeSingle();
      if (existing.data?.reference)
        return Response.json({ reference: existing.data.reference, idempotent: true }, { headers: { "Cache-Control": "no-store" } });
      // Retko: isti slučajni evidencijski broj. Novi pokušaj dobija drugi broj.
      ({ data, error } = await admin.from("customer_complaints").insert(row).select("reference").single());
    }
    if (error || !data?.reference) {
      if (error) console.error("Reklamacija nije sacuvana", { code: error.code });
      throw new HttpError(503, "Reklamacija nije sačuvana. Pokušajte ponovo ili nam pišite e-mailom.");
    }
    const reference = String(data.reference);
    after(async () => {
      try {
        const { data: podesavanja, error: greska } = await admin
          .from("shop_settings").select("contact_email").eq("id", true).maybeSingle();
        if (greska) console.error("Kontakt prodavnice nije procitan", { reference });
        const kontakt = String(podesavanja?.contact_email ?? "").trim() || undefined;
        const podaci: PodaciReklamacije = {
          reference, fullName: body.fullName, email: body.email, phone: body.phone,
          orderReference: body.orderReference, purchaseDate: body.purchaseDate,
          product: body.product, description: body.description, remedy: body.remedy ?? null, kontakt,
        };
        const potvrda = await posalji({ to: body.email, ...potvrdaReklamacije(podaci) }, { idempotencyKey: `complaint-${reference}-customer` });
        if (!potvrda.sent) console.error("Potvrda reklamacije nije poslata", { reference, razlog: potvrda.reason });
        if (!kontakt) {
          console.error("Reklamacija bez kontakta prodavnice", { reference });
          return;
        }
        const obavestenje = await posalji({ to: kontakt, ...novaReklamacija(podaci) }, { idempotencyKey: `complaint-${reference}-shop` });
        if (!obavestenje.sent) console.error("Obavestenje o reklamaciji nije poslato", { reference, razlog: obavestenje.reason });
      } catch (greska) {
        console.error("Mejlovi reklamacije nisu poslati", { reference, razlog: greska instanceof Error ? greska.name : "greska" });
      }
    });
    return Response.json({ reference }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
