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
};
export type PostExpressState = {
  preferences: PostExpressPreferences;
  portalVerifiedAt: string | null;
  wspStatus: "not_registered" | "verified" | "unknown";
  heartbeatAt: string | null;
  job: PostExpressJob | null;
};

export function splitShipmentAddress(address: string) {
  const match = /^(.+?)\s+(\d{1,9}|BB)([A-ZČĆŠĐŽ])?(?:\s*,\s*(.*))?$/iu.exec(address.trim());
  if (!match) return { street: address.trim(), number: "", subnumber: "", addressNote: "" };
  return { street: match[1].trim(), number: match[2].toUpperCase(), subnumber: match[3] ?? "", addressNote: match[4] ?? "" };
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

export const postExpressErrorText: Record<string, string> = {
  login: "Pristup portalu nije uspeo. Proverite nalog kod Pošte.",
  form: "Poštin obrazac se promenio ili nije dostupan.",
  address: "Pošta nije potvrdila naselje ili ulicu. Proverite adresu i pokušajte ponovo.",
  date: "Datum ili termin predaje nije prihvaćen. Izaberite novi termin.",
  payment: "Proverite podešavanja plaćanja i tekući račun za otkupninu.",
  validation: "Pošta traži dopunu podataka. Proverite adresu, termin, masu i plaćanje.",
  stale: "Porudžbina ili isporuka se promenila. Osvežite podatke.",
  expired: "Obrada je prekinuta pre čuvanja. Možete pokušati ponovo.",
  uncertain: "Portal nije potvrdio ishod. Pronađite zahtev po primaocu u Web Express-u pre bilo kakvog novog unosa.",
  saved: "Otvorite pregled zahteva kod Pošte radi slanja i štampe adresnice.",
};
