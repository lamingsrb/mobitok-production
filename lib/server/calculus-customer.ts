import { createHash } from "node:crypto";
import { z } from "zod";
import { CalculusRefusal, callCalculus, confirmedCalculusRows, type CalculusConfig } from "./calculus";
import { getAdminClient } from "./supabase";

// The shop already validated the order. Only tidy the values for a card: a missing
// or oddly written contact detail must not send the invoice to the shared buyer.
const part = (max: number) => z.string()
  .transform(value => value.replace(/[\u0000-\u001f\u007f\ufffe\uffff]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim());
const person = z.object({
  fullName: part(120).pipe(z.string().min(2)),
  // The e-mail is also a search filter, so quotes and wildcards are not accepted.
  email: z.string().trim().max(254).email().regex(/^[^'%*?\\]+$/),
  address: part(160).catch(""), city: part(80).catch(""), phone: part(40).catch(""),
  postalCode: part(12).transform(value => value.replace(/^(\d{2}) (\d{3})$/, "$1$2")).catch(""),
  billingCompany: z.null().optional(),
});
type Person = z.infer<typeof person>;
type Row = Record<string, string>;
const text = (value?: string) => value?.trim().normalize("NFC").toLowerCase().replace(/\s+/g, " ") ?? "";
// "Vasiljevic Ana" and "Ana Vasiljević" are the same person on one e-mail address.
const nameKey = (value?: string) => text(value).replace(/đ/g, "dj").normalize("NFD")
  .replace(/\p{M}/gu, "").split(" ").sort().join(" ");

export type BuyerStatus = "matched" | "created" | "check" | "unconfirmed";
type Buyer = { status: BuyerStatus; id?: string };
const review: Buyer = { status: "check" };
const uncertain: Buyer = { status: "unconfirmed" };

function samePerson(row: Row, c: Person, shared: string) {
  return /^[1-9]\d{0,9}$/.test(row.ID ?? "") && row.ID !== shared && row.pravnofizicko === "F" &&
    [row.zvanicninaziv, row.interninaziv].some(name => nameKey(name) === nameKey(c.fullName));
}

// One person is the same name on the same e-mail address, which is where Calculus
// sends the receipt. A household or a shop account can share an address, so a card
// of somebody else is never a conflict: that buyer gets a card of their own.
// Among repeated cards prefer the one with the ordered address, then the newest.
function findBuyer(rows: Row[], c: Person, shared: string): string | undefined {
  const atAddress = (row: Row) => Number(text(row.adresa) === text(c.address) && row.postanskibroj === c.postalCode);
  return rows.filter(row => samePerson(row, c, shared) && text(row.email) === text(c.email))
    .sort((a, b) => atAddress(b) - atAddress(a) || Number(b.ID) - Number(a.ID))[0]?.ID;
}

// A durable claim across workers, orders and lost responses. No customer data is
// copied to the claim table. The hashes identify the person, not only the contact,
// and the day: by the next day the directory itself shows whether the card exists.
async function reserveContact(orderId: string, c: Person) {
  const digest = (...parts: string[]) => createHash("sha256").update(parts.join("\n")).digest("hex");
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade" }).format(new Date());
  const identity = [day, text(c.email), nameKey(c.fullName)];
  const { error } = await getAdminClient(AbortSignal.timeout(3000))
    .from("calculus_customer_attempts").insert({
      order_id: orderId, email_hash: digest(...identity), phone_hash: digest(...identity, "phone", c.phone),
    });
  return !error;
}

// Called only by the winning FA export, after its payment and article checks.
// Never mutate a card or repeat an insert that may have succeeded. Re-read the
// directory even if the response was lost.
export async function resolveRetailBuyer(config: CalculusConfig, orderId: string, customer: unknown): Promise<Buyer> {
  const parsed = person.safeParse(customer);
  if (!parsed.success) {
    console.warn("Calculus buyer: incomplete order fields", parsed.error.issues.map(issue => issue.path.join(".")).join(","));
    return review;
  }
  const c = parsed.data;
  const shared = config.settings.customerId;
  const deadline = Date.now() + 18_000;
  const lookup = async (values: { email: string } | { ID: string }) => {
    const raw = await callCalculus(config, "PodaciKomitenta", values, { deadline, timeout: 4500 });
    const fields = new Set(Array.from(raw.matchAll(/<(?:[\w-]+:)?element\b[^>]*\bname="(\w+)"/g), m => m[1]));
    if (!["ID", "pravnofizicko", "email", "adresa", "postanskibroj", "zvanicninaziv"]
      .every(field => fields.has(field))) throw new Error("Unknown directory");
    return confirmedCalculusRows(raw);
  };
  const byMail = async () => findBuyer(await lookup({ email: c.email }), c, shared);
  try {
    const known = await byMail();
    if (known) return { status: "matched", id: known };
    const reserved = await reserveContact(orderId, c);
    const latest = await byMail();
    if (latest) return { status: "matched", id: latest };
    if (!reserved || deadline - Date.now() < 6500) {
      console.warn("Calculus buyer: card not inserted", reserved ? "deadline" : "already attempted");
      return uncertain;
    }
    // General Komitenti register with a physical person flag, not the distinct FL method
    // which requires a national ID.
    const insert = async (pib: string) => (await callCalculus(config, "UbaciKomitenta", {
      naziv: c.fullName, pib, adresa: c.address, postbr: c.postalCode, mesto: c.city,
      tel: c.phone, mail: c.email, pravnofizicko: "F",
    }, { deadline: deadline - 2500, timeout: 6000, maxBytes: 16_384 })).trim();
    // A private person has no PIB. While Calculus is set to require one, it refuses the card
    // without a message (24.12.2026). Only then is the plain mark "FL" sent, never a number
    // that could pass for a tax ID, and only after the directory confirms there is no card.
    const result = await insert("").catch(async (error: unknown) => {
      if (!(error instanceof CalculusRefusal) || deadline - Date.now() < 6500 || await byMail()) return "";
      return insert("FL").catch(() => "");
    });
    // The returned key is the card. Calculus may store the place or phone in its
    // own format, so only the person is verified, not every contact field.
    if (/^[1-9]\d{0,9}$/.test(result)) {
      const rows = (await lookup({ ID: result })).filter(row => row.ID === result);
      if (rows.length === 1 && samePerson(rows[0], c, shared)) return { status: "created", id: result };
    }
    const id = await byMail();
    if (id) return { status: "matched", id };
    console.warn("Calculus buyer: insert not confirmed", result ? `reply of ${result.length} characters` : "no reply");
    return uncertain;
  } catch (error) {
    console.warn("Calculus buyer: directory unavailable", error instanceof Error ? error.name : "");
    return uncertain;
  }
}
