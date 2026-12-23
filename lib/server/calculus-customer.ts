import { createHash } from "node:crypto";
import { z } from "zod";
import { callCalculus, confirmedCalculusRows, type CalculusConfig } from "./calculus";
import { getAdminClient } from "./supabase";

const part = z.string().trim().min(1).max(160).regex(/^[^\u0000-\u001f\ufffe\uffff]+$/u);
const person = z.object({
  fullName: part.max(120).regex(/^\S+\s+\S/u), address: part, city: part.max(80),
  postalCode: z.string().trim().regex(/^\d{5}$/),
  email: z.string().trim().max(254).email().regex(/^[^'%*?\\]+$/),
  phone: z.string().trim().max(40).regex(/^\+?[\d ()/-]+$/),
  billingCompany: z.null().optional(),
});
type Person = z.infer<typeof person>;
type Row = Record<string, string>;
const text = (value?: string) => value?.trim().normalize("NFC").toLowerCase().replace(/\s+/g, " ");
function localPhone(value: string) {
  if (!/^\+?[\d ()/-]+$/.test(value)) return "";
  const digits = value.replace(/\D/g, "").replace(/^(?:00381|381)0?/, "0");
  return /^0[1-9]\d{7,8}$/.test(digits) ? digits : "";
}

export type BuyerStatus = "matched" | "created" | "check" | "unconfirmed";
type Buyer = { status: BuyerStatus; id?: string };
const review: Buyer = { status: "check" };
const uncertain: Buyer = { status: "unconfirmed" };

function exactBuyer(rows: Row[], c: Person, shared: string, inserted = false): string | undefined {
  const r = rows[0];
  if (rows.length !== 1 || !/^[1-9]\d{0,9}$/.test(r.ID) || r.ID === shared || r.pravnofizicko !== "F") return;
  // A postal delivery area can have a different name from the municipality.
  // Require the exact street, postal code, legal name and contact address together.
  if (text(r.zvanicninaziv || r.interninaziv) !== text(c.fullName) || text(r.email) !== text(c.email) ||
      text(r.adresa) !== text(c.address) || r.postanskibroj !== c.postalCode ||
      ((inserted || r.tel) && localPhone(r.tel ?? "") !== localPhone(c.phone)) ||
      (inserted && text(r.mesto) !== text(c.city))) return;
  return r.ID;
}

// A durable claim across workers, orders and lost responses. No customer data is
// copied to the claim table. A claimed contact can only be looked up on retries.
async function reserveContact(orderId: string, email: string, phone: string) {
  const digest = (s: string) => createHash("sha256").update(s).digest("hex");
  const { error } = await getAdminClient(AbortSignal.timeout(3000))
    .from("calculus_customer_attempts").insert({
      order_id: orderId, email_hash: digest(email.toLowerCase()), phone_hash: digest(phone),
    });
  return !error;
}

// Called only by the winning FA export, after its payment and article checks.
// Never mutate a contact or retry an insert. Re-read the directory even if
// the response was lost. A partial match must not redirect a receipt.
export async function resolveRetailBuyer(config: CalculusConfig, orderId: string, customer: unknown): Promise<Buyer> {
  const parsed = person.safeParse(customer);
  if (!parsed.success || !localPhone(parsed.data.phone)) return review;
  const c = parsed.data;
  const phone = localPhone(c.phone);
  const deadline = Date.now() + 18_000;
  const lookup = async (values: { email: string } | { tel: string }) => {
    const raw = await callCalculus(config, "PodaciKomitenta", values, { deadline, timeout: 4500 });
    const fields = new Set(Array.from(raw.matchAll(/<(?:[\w-]+:)?element\b[^>]*\bname="(\w+)"/g), m => m[1]));
    if (!["ID", "pravnofizicko", "email", "tel", "adresa", "mesto", "postanskibroj", "zvanicninaziv"]
      .every(field => fields.has(field))) throw new Error("Unknown directory");
    return confirmedCalculusRows(raw);
  };
  const byMail = () => lookup({ email: c.email });
  try {
    const rows = await byMail();
    if (rows.length) {
      const id = exactBuyer(rows, c, config.settings.customerId);
      return id ? { status: "matched", id } : review;
    }
    // Look for a customer registered under another email before inserting.
    for (const tel of new Set([phone, "+381" + phone.slice(1), c.phone])) {
      if ((await lookup({ tel })).length) return review;
    }
    if (deadline - Date.now() < 8500) return uncertain;
    const reserved = await reserveContact(orderId, c.email, phone);
    const latest = await byMail();
    if (latest.length) {
      const id = exactBuyer(latest, c, config.settings.customerId);
      return id ? { status: "matched", id } : review;
    }
    if (!reserved || deadline - Date.now() < 6500) return uncertain;
    // General Komitenti register with a physical person flag. Never synthesize
    // a tax ID or use the distinct FL method which requires a national ID.
    const result = await callCalculus(config, "UbaciKomitenta", {
      naziv: c.fullName, adresa: c.address, postbr: c.postalCode, mesto: c.city,
      tel: c.phone, mail: c.email, pravnofizicko: "F",
    }, { deadline: deadline - 2500, timeout: 6000, maxBytes: 16_384 }).catch(() => "");
    const id = exactBuyer(await byMail(), c, config.settings.customerId, true);
    if (id && result.trim() === id) return { status: "created", id };
    if (id && !result) return { status: "matched", id };
    return uncertain;
  } catch {
    return uncertain;
  }
}
