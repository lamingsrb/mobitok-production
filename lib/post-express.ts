import { z } from "zod";

const clean = (min: number, max: number) => z.string().trim().min(min).max(max)
  .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value), "Unesite podatke u jednom redu.");

export const webExpressPortal = "https://webexpress.posta.rs/Pages/PERList.aspx";
export const webExpressNew = "https://webexpress.posta.rs/Pages/CreatePER.aspx";
export const postExpressTracking = "https://www.posta.rs/lat/alati/pracenje-posiljke.aspx";

export const postExpressPreferences = z.strictObject({
  service: z.enum(["29", "58"]),
  pickup: z.enum(["1", "2"]),
  payer: z.enum(["1", "2"]),
  from: z.string().regex(/^(?:[01]\d|2[0-3]):(?:00|30)$|^$/),
  to: z.string().regex(/^(?:[01]\d|2[0-3]):(?:00|30)$|^$/),
  bank: z.string().trim().max(20).refine(value => value === "" || /^\d{3}-\d{1,13}-\d{2}$/.test(value), "Unesite račun u formatu 000-0000000000000-00."),
  paymentCode: z.enum(["120", "121", "189", "190"]),
  model: z.enum(["", "00"]),
  content: clean(2, 100),
}).refine(value => value.pickup !== "2" || (value.from !== "" && value.to > value.from), "Izaberite ispravan termin preuzimanja.");

export type PostExpressPreferences = z.infer<typeof postExpressPreferences>;

export const defaultPostExpressPreferences: PostExpressPreferences = {
  service: "58", pickup: "1", payer: "1", from: "", to: "", bank: "", paymentCode: "189", model: "",
  content: "Roba iz internet prodavnice",
};

export const postExpressInput = z.strictObject({
  orderId: z.uuid(), version: z.number().int().positive(),
  weightGrams: z.number().int().min(1).max(50_000),
  city: clean(2, 100), street: clean(2, 100),
  number: z.string().trim().regex(/^(?:\d{1,9}|BB)$/i, "Unesite kućni broj ili BB."),
  subnumber: clean(0, 9), apartment: clean(0, 9), addressNote: clean(0, 160),
  date: z.iso.date(),
  preferences: postExpressPreferences,
  savePreferences: z.boolean(),
});

export type PostExpressInput = z.infer<typeof postExpressInput>;
export type PostExpressJob = {
  status: "queued" | "preparing" | "submitting" | "saved" | "review" | "failed";
  code: string | null;
  portal_reference: string | null;
  tracking_number: string | null;
  updated_at: string;
  message?: string | null;
  label?: PostExpressLabel | null;
};
const labelParty = z.object({
  name: z.string(), phone: z.string(), contact: z.string(), street: z.string(), city: z.string(), office: z.string(), pak: z.string(),
});
// Written by the server worker after Pošta confirms a registration; amounts are in para (0.01 RSD).
export const postExpressLabel = z.object({
  number: z.string().regex(/^[A-Z]{2}\d{9}RS$/), reference: z.string(), service: z.string(), services: z.array(z.string()),
  sender: labelParty, recipient: labelParty, weightGrams: z.number(), valuePara: z.number(), codPara: z.number(),
  account: z.string(), paymentCode: z.string(), model: z.string(), paymentReference: z.string(), content: z.string(),
  payer: z.enum(["POF", "POG"]), postagePara: z.number(), note: z.string(), date: z.iso.date(),
  registeredAt: z.iso.datetime({ offset: true }).optional(),
});
export type PostExpressLabel = z.infer<typeof postExpressLabel>;
// "wsp" registers the shipment directly and returns its number; "portal" prepares a Web Express draft.
export type PostExpressState = {
  transport?: "portal" | "wsp";
  preferences: PostExpressPreferences;
  portalVerifiedAt: string | null;
  wspStatus: "not_registered" | "verified" | "unknown";
  heartbeatAt: string | null;
  job: PostExpressJob | null;
  retry?: PostExpressInput;
};

export function splitShipmentAddress(address: string) {
  const match = /^(.+?)\s+(\d{1,9}|BB)([A-ZČĆŠĐŽ])?(?:\s*\/\s*(\d{1,8}[A-ZČĆŠĐŽ]?|\d{9}))?(?:\s*,\s*(.*))?$/iu.exec(address.trim());
  if (!match) return { street: address.trim(), number: "", subnumber: "", apartment: "", addressNote: "" };
  return { street: match[1].trim(), number: match[2].toUpperCase(), subnumber: match[3] ?? "", apartment: match[4] ?? "", addressNote: match[5] ?? "" };
}

export function postExpressAddress(city: string, address: ReturnType<typeof splitShipmentAddress>) {
  const zvezdara = /^(?:Zvezdara|Звездара)$/iu.test(city.trim());
  if (!zvezdara) return { ...address, city };
  const addressNote = /(?:Zvezdara|Звездара)/iu.test(address.addressNote)
    ? address.addressNote : [address.addressNote, "Opština Zvezdara"].filter(Boolean).join(", ");
  return { ...address, city: "Beograd", addressNote };
}

export function lastPostExpressDay(today = belgradeDay()) {
  const day = new Date(today + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() + 7);
  return day.toISOString().slice(0, 10);
}

// Restore only a validated draft from the same order and fulfillment revision.
// Recheck the current payout account instead of reviving an obsolete one.
export function postExpressRetryInput(input: unknown, orderId: string, version: number, preferences: PostExpressPreferences, today = belgradeDay()) {
  const parsed = postExpressInput.safeParse(input);
  if (!parsed.success || parsed.data.orderId !== orderId || parsed.data.version !== version) return;
  const data = parsed.data;
  const { city, street, number, subnumber, apartment, addressNote } = data;
  return {
    ...data, ...postExpressAddress(city, { street, number, subnumber, apartment, addressNote }),
    date: data.date < today || data.date > lastPostExpressDay(today) ? today : data.date,
    preferences: { ...data.preferences, bank: preferences.bank },
    savePreferences: false,
  };
}

export function belgradeDay(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Belgrade", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export const postExpressStatusLabels: Record<PostExpressJob["status"], string> = {
  queued: "Čeka obradu", preparing: "Popunjavanje zahteva", submitting: "Čuvanje kod Pošte",
  saved: "Zahtev sačuvan u Web Express-u", review: "Proverite zahtev kod Pošte", failed: "Zahtev još nije sačuvan",
};

export const wspStatusLabels: Record<PostExpressJob["status"], string> = {
  queued: "Čeka obradu", preparing: "Provera adrese kod Pošte", submitting: "Registracija kod Pošte",
  saved: "Pošiljka je registrovana", review: "Proverite pošiljku kod Pošte", failed: "Pošiljka nije registrovana",
};

/** WSP has one service and no pickup time. Fixed values keep the shared draft valid. */
export function wspPreferences(preferences: PostExpressPreferences): PostExpressPreferences {
  return { ...preferences, service: "58", model: "00", ...(preferences.pickup === "2" ? { from: "08:00", to: "16:00" } : {}) };
}

export type PostExpressMovement = { status: "registered" | "accepted" | "in_progress" | "delivered" | "returned" | "review" | "unknown"; place: string; at: string };
export const postExpressMovementLabels: Record<PostExpressMovement["status"], string> = {
  registered: "Najavljena Pošti, čeka predaju", accepted: "Primljena u Pošti", in_progress: "Na putu", delivered: "Uručena primaocu", returned: "Vraćena pošiljaocu",
  review: "Proverite pošiljku kod Pošte", unknown: "Pošta još nema potvrđeno kretanje",
};

export const postExpressErrorText: Record<string, string> = {
  login: "Pristup portalu nije uspeo. Proverite nalog kod Pošte.",
  form: "Poštin obrazac se promenio ili nije dostupan.",
  address: "Pošta nije prepoznala adresu. U polje Mesto unesite naselje, a u Ulicu samo naziv ulice. Kućni broj, podbroj i stan imaju posebna polja.",
  date: "Datum ili termin predaje nije prihvaćen. Izaberite novi termin.",
  payment: "Proverite podešavanja plaćanja i tekući račun za otkupninu.",
  validation: "Pošta nije prihvatila podatke. Proverite broj telefona primaoca, masu u gramima i termin predaje. Za srpske brojeve automatski prilagođavamo prefiks +381.",
  stale: "Porudžbina ili isporuka se promenila. Osvežite podatke.",
  expired: "Obrada je prekinuta pre čuvanja. Možete pokušati ponovo.",
  uncertain: "Portal nije potvrdio ishod. Pronađite zahtev po primaocu u Web Express-u pre bilo kakvog novog unosa.",
  saved: "Otvorite pregled zahteva kod Pošte radi slanja i štampe adresnice.",
};
