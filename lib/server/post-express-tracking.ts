import { z } from "zod";
import type { PostExpressMovement } from "@/lib/post-express";

// Pošta WSP group tracking, transaction 64. The authenticated call is made by
// scripts/post-express-worker.py, which stores the movements read here.
export const POST_EXPRESS_TRACKING_TRANSACTION = 64;

const trackingNumber = z.string().trim().min(1).max(64).regex(/^[\x21-\x7e]+$/);
const trackingNumbers = z.array(trackingNumber).min(1).max(1000).refine(
  numbers => new Set(numbers).size === numbers.length,
  "Prijemni brojevi pošiljaka moraju biti jedinstveni.",
);

export function preparePostExpressTracking(numbers: readonly string[]) {
  return {
    transactionType: POST_EXPRESS_TRACKING_TRANSACTION,
    // Track actual receipt numbers only and exclude temporary events.
    inputJson: JSON.stringify({
      EksterniBroj: "",
      UkljucitiPrivremeneStatuse: "",
      Posiljke: trackingNumbers.parse(numbers),
    }),
  };
}

const resultEnvelope = z.object({ Rezultat: z.number().int(), StrOut: z.string().nullish() });
const resultPayload = z.object({ Posiljke: z.array(z.unknown()).max(1000) });
const shipment = z.object({
  PrijemniBroj: trackingNumber,
  Prijem: z.unknown().optional(),
  UrucenjePrimaocu: z.unknown().optional(),
  Konacno: z.unknown().optional(),
});
const movement = z.object({
  PrijemniBroj: trackingNumber,
  StatusSifra: z.string().regex(/^[A-Z]{2}(?:;[A-Z]{2}|;)?$/),
  Retur: z.enum(["", "N", "D"]),
  Privremen: z.literal(""),
  Konacno: z.boolean(),
});

export type PostExpressTrackingStatus = "registered" | "accepted" | "in_progress" | "delivered" | "returned" | "review" | "unknown";
export type PostExpressTrackingEvidence = {
  number: string;
  status: PostExpressTrackingStatus;
  reason?: "service_error" | "invalid_response" | "missing_shipment" | "duplicate_shipment" | "unconfirmed_movement";
};

function confirmedMovement(raw: unknown, number: string) {
  const parsed = movement.safeParse(raw);
  if (!parsed.success || parsed.data.PrijemniBroj !== number) return null;
  const [code, supplement = ""] = parsed.data.StatusSifra.split(";");
  return { code, supplement, returning: parsed.data.Retur === "D", final: parsed.data.Konacno };
}

function shipmentStatus(row: z.infer<typeof shipment>): PostExpressTrackingStatus {
  const number = row.PrijemniBroj;
  // Final UR alone is ambiguous: Retur distinguishes delivery to the recipient
  // from return to the sender. UR;OZ is a recall and requires staff review.
  if (row.Konacno != null) {
    const event = confirmedMovement(row.Konacno, number);
    if (!event?.final) return "unknown";
    if (event.code === "UR" && !event.supplement) {
      const lastDelivery = confirmedMovement(row.UrucenjePrimaocu, number);
      if (row.UrucenjePrimaocu != null && (!lastDelivery ||
        (lastDelivery.final && (lastDelivery.code !== "UR" || lastDelivery.supplement || lastDelivery.returning !== event.returning)))) {
        return "unknown";
      }
      return event.returning ? "returned" : "delivered";
    }
    if (["VR", "IG", "NI"].includes(event.code) || (event.code === "UR" && event.supplement === "OZ")) return "review";
    return "unknown";
  }
  if (row.UrucenjePrimaocu != null) {
    const event = confirmedMovement(row.UrucenjePrimaocu, number);
    if (!event || event.final) return "unknown";
    if (["VR", "IG", "NI"].includes(event.code) || (event.code === "UR" && event.supplement === "OZ")) return "review";
    if (!event.supplement && !event.returning && ["OT", "IZ", "PU", "ND"].includes(event.code)) return "in_progress";
    return "unknown";
  }
  const accepted = confirmedMovement(row.Prijem, number);
  if (!accepted || accepted.supplement || accepted.returning || accepted.final) return "unknown";
  // EP is missing from the guide: Pošta has the electronic data, but not the parcel yet.
  return accepted.code === "PR" ? "accepted" : accepted.code === "EP" ? "registered" : "unknown";
}

// This parser returns evidence only. No transport, storage, or order transitions
// take place here, and the person's signature or any raw WSP message is discarded.
export function interpretPostExpressTracking(numbers: readonly string[], response: unknown): PostExpressTrackingEvidence[] {
  const requested = trackingNumbers.parse(numbers);
  const allUnknown = (reason: PostExpressTrackingEvidence["reason"]) => requested.map(number => ({ number, status: "unknown" as const, reason }));
  const envelope = resultEnvelope.safeParse(response);
  if (!envelope.success) return allUnknown("invalid_response");
  if (envelope.data.Rezultat !== 0) return allUnknown("service_error");
  if (!envelope.data.StrOut || envelope.data.StrOut.length > 8_000_000) return allUnknown("invalid_response");

  let payload: unknown;
  try { payload = JSON.parse(envelope.data.StrOut); }
  catch { return allUnknown("invalid_response"); }
  const parsed = resultPayload.safeParse(payload);
  if (!parsed.success) return allUnknown("invalid_response");

  const rows = new Map<string, z.infer<typeof shipment>[] >();
  for (const raw of parsed.data.Posiljke) {
    const row = shipment.safeParse(raw);
    if (!row.success) continue;
    const matches = rows.get(row.data.PrijemniBroj) ?? [];
    matches.push(row.data);
    rows.set(row.data.PrijemniBroj, matches);
  }
  return requested.map(number => {
    const matches = rows.get(number) ?? [];
    if (!matches.length) return { number, status: "unknown", reason: "missing_shipment" };
    if (matches.length !== 1) return { number, status: "unknown", reason: "duplicate_shipment" };
    const status = shipmentStatus(matches[0]);
    return status === "unknown" ? { number, status, reason: "unconfirmed_movement" } : { number, status };
  });
}

const place = z.object({ Mesto: z.string().max(80), Datum: z.string().max(30) });

/** Movement stored by the server worker, already without the signature. */
export function storedPostExpressMovement(number: string, stored: unknown): PostExpressMovement {
  const [{ status }] = interpretPostExpressTracking([number], { Rezultat: 0, StrOut: JSON.stringify({ Posiljke: [stored] }) });
  const row = shipment.safeParse(stored);
  const last = row.success && status !== "unknown"
    ? place.safeParse(row.data.Konacno ?? row.data.UrucenjePrimaocu ?? row.data.Prijem) : null;
  return { status, place: last?.success ? last.data.Mesto : "", at: last?.success ? last.data.Datum : "" };
}
