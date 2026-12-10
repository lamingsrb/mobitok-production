import { apiError, rateLimit } from "@/lib/server/http";
import { getAdminClient, HttpError, requireAdmin } from "@/lib/server/supabase";

export const runtime = "nodejs";

// Evidencija reklamacija prijavljenih preko sajta (feedback 10.12.2026).
// Prodavnica dobija i mejl, a ovde vidi sve prijave i kada mejl ne stigne.
export async function GET(request: Request) {
  try {
    const user = await requireAdmin(request);
    await rateLimit(request, "admin-complaints-read", 240, user.id);
    const { data, error } = await getAdminClient()
      .from("customer_complaints")
      .select("id,reference,full_name,email,phone,order_reference,purchase_date,product,description,remedy,status,created_at")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) throw new HttpError(503, "Reklamacije trenutno nisu dostupne. Pokušajte ponovo.");
    return Response.json({ complaints: data ?? [] }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
