import { z } from "zod";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { getAdminClient, HttpError, requireAdmin } from "@/lib/server/supabase";
import { paymentEventDigest, paymentHeaders, type PaymentAttemptRow } from "@/lib/server/payments";
import { executeRaiffeisenOperation, inspectRaiffeisenTransaction } from "@/lib/server/raiffeisen-operations";
import type { OperationState } from "@/lib/transaction-types";

export const runtime = "nodejs";
export const maxDuration = 60;

const filters = z.strictObject({
  method: z.enum(["all", "card", "ips_qr", "cod"]).default("all"),
  status: z.enum(["all", "attention", "pending", "authorized", "paid", "refunded", "closed"]).default("all"),
  query: z.string().trim().max(100).regex(/^[^\p{Cc}]*$/u).default(""),
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const command = z.union([
  z.strictObject({ orderId: z.uuid(), action: z.literal("inspect") }),
  z.strictObject({
    orderId: z.uuid(), action: z.enum(["captured", "voided", "refunded"]),
    confirmed: z.literal(true), idempotencyKey: z.uuid(),
    amountMinor: z.number().int().positive().max(999_999_999_999),
  }),
  z.strictObject({
    orderId: z.uuid(), action: z.enum(["manual_confirmed", "manual_declined"]),
    confirmed: z.literal(true), requestId: z.uuid(), occurredAtISO: z.iso.datetime(),
    reference: z.string().trim().min(3).max(120).regex(/^[\p{L}\d_.:/ -]+$/u).refine(v => !/(?:\d[ -]*){12,}/.test(v)),
  }),
]);

const resultMessages: Record<OperationState, string> = {
  processing: "Zahtev je primljen. Sačekaj potvrdu banke pre dalje obrade.",
  uncertain: "Ishod nije potvrđen. Ne ponavljaj zahtev. Proveri transakciju na portalu banke.",
  declined: "Operacija nije izvršena. Proveri stanje i uslove na portalu banke.",
  confirmed: "Operacija je potvrđena i evidentirana.",
};
function result(state: OperationState, message = resultMessages[state]) {
  return Response.json({ state, message }, { headers: paymentHeaders });
}

const conflicts: Record<string, string> = {
  PAYMENT_OPERATION_PENDING: "Zahtev je već u obradi. Osveži podatke i proveri ishod u banci.",
  PAYMENT_IDEMPOTENCY_CONFLICT: "Zahtev je već upotrebljen za druge podatke. Osveži transakciju.",
  PAYMENT_OPERATION_STATE: "Stanje plaćanja se promenilo. Osveži transakciju.",
  PAYMENT_DISPATCH_REQUIRED: "Najpre evidentiraj predaju pošiljke kuriru.",
  PAYMENT_ACTIVE_PROCUREMENT: "Najpre razreši aktivnu nabavku.",
  PAYMENT_CONTEXT_MISMATCH: "Iznos ili podaci o plaćanju ne odgovaraju ovoj porudžbini.",
  PAYMENT_INVALID_INPUT: "Proveri iznos, vreme operacije i referencu banke.",
  PAYMENT_NOT_FOUND: "Transakcija nije pronađena.",
};
function databaseError(message = ""): never {
  for (const [code, detail] of Object.entries(conflicts)) {
    if (message.includes(code)) throw new HttpError(409, detail);
  }
  throw new HttpError(503, "Osveži pregled i proveri stanje u banci pre nastavka.");
}

export async function GET(request: Request) {
  try {
    const user = await requireAdmin(request);
    const query = filters.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) throw new HttpError(400, "Proveri filtere pretrage.");
    const { method, status, query: search, page } = query.data;
    const { data, error } = await getAdminClient(AbortSignal.timeout(9000)).rpc("admin_transaction_page", {
      p_actor_id: user.id, p_method: method, p_status: status, p_query: search, p_page: page,
    });
    if (error || !data) throw new HttpError(503, "Pregled transakcija trenutno nije dostupan.");
    return Response.json(data, { headers: paymentHeaders });
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  try {
    const user = await requireAdmin(request);
    const body = await parseBody(request, command, 2048);
    const inspect = body.action === "inspect";
    await rateLimit(request, inspect ? "card-inquiry" : "card-operation", inspect ? 60 : 30, user.id);
    const db = getAdminClient(AbortSignal.timeout(15_000));

    if ("requestId" in body) {
      const check = await db.from("card_operation_requests").select("id")
        .eq("id", body.requestId).eq("order_id", body.orderId).maybeSingle();
      if (check.error || !check.data) throw new HttpError(409, "Proveri koji zahtev želiš da razrešiš.");
      const { data, error } = await db.rpc("finish_card_operation", {
        p_actor_id: user.id, p_request_id: body.requestId, p_result: body.action,
        p_reference: body.reference, p_occurred_at: body.occurredAtISO,
      });
      if (error || !data) databaseError(error?.message);
      return result(data.state, "Ručna provera je evidentirana. Banci nije poslat novi zahtev.");
    }

    // A completed release changes the bank's state. Return the existing request
    // before requiring a new preauthorization proof, even if the worker is now offline.
    if (body.action === "voided") {
      const prior = await db.from("card_operation_requests").select("actor_id,order_id,operation,amount_minor,state")
        .eq("request_key", body.idempotencyKey).maybeSingle();
      if (prior.error) databaseError();
      if (prior.data) {
        if (prior.data.actor_id !== user.id || prior.data.order_id !== body.orderId ||
            prior.data.operation !== body.action || prior.data.amount_minor !== body.amountMinor)
          databaseError("PAYMENT_IDEMPOTENCY_CONFLICT");
        return result(prior.data.state);
      }
    }

    const attempt = await db.from("payment_attempts").select("*").eq("order_id", body.orderId)
      .eq("environment", "production").eq("test_mode", false)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
    if (attempt.error || !attempt.data) throw new HttpError(409, "Nema odgovarajućeg kartičnog plaćanja.");
    const row = attempt.data as PaymentAttemptRow;
    if (body.action === "inspect" || body.action === "voided") {
      const proof = await inspectRaiffeisenTransaction(row);
      if (!proof) throw new HttpError(409, "Nije moguće pouzdano potvrditi stanje. Proveri portal banke.");
      const { state, amountMinor, occurredAt } = proof;
      if (body.action === "inspect") return Response.json({ state, amountMinor, occurredAt }, { headers: paymentHeaders });
      if (state !== "authorized" || amountMinor !== body.amountMinor) databaseError("PAYMENT_CONTEXT_MISMATCH");
      const service = await db.from("card_release_service").select("last_seen_at").eq("id", true).maybeSingle();
      const age = Date.now() - Date.parse(service.data?.last_seen_at);
      if (service.error || !(age >= 0 && age <= 180_000))
        throw new HttpError(503, "Oslobađanje trenutno nije dostupno. Zahtev nije poslat.");
    }

    // The database verifies the order, amount, original authorization, shipment
    // and any outstanding requests under lock. Only a NEW claim permits a POST.
    const { data: claim, error } = await db.rpc("begin_card_operation", {
      p_actor_id: user.id, p_order_id: body.orderId, p_attempt_id: row.id, p_operation: body.action,
      p_amount_minor: body.amountMinor, p_request_key: body.idempotencyKey,
    });
    if (error || !claim) databaseError(error?.message);
    if (claim.execute !== true || body.action === "voided") return result(claim.state);
    if (claim.orderId !== body.orderId || claim.attemptId !== row.id || claim.operation !== body.action ||
        claim.amountMinor !== body.amountMinor || claim.state !== "processing" || !claim.requestId) databaseError();

    try {
      const bank = await executeRaiffeisenOperation(row, body.action);
      const blocked = bank.outcome === "blocked";
      const { data, error } = await getAdminClient(AbortSignal.timeout(8000)).rpc("finish_card_operation", {
        p_actor_id: user.id, p_request_id: claim.requestId,
        p_result: bank.outcome === "confirmed" ? "confirmed" : bank.outcome === "unknown" ? "uncertain" : "declined",
        p_evidence_digest: bank.digest ?? (blocked ? paymentEventDigest("blocked:" + claim.requestId) : null),
        p_bank_code: blocked ? "900" : bank.bankCode ?? null, p_occurred_at: bank.proof?.occurredAt ?? null,
      });
      if (error || !data) return result("uncertain");
      return result(data.state, blocked ? "Uslovi za ovu operaciju nisu potvrđeni. Zahtev nije poslat banci." : undefined);
    } catch {
      // A lost response, including a failed database write, must never cause a second gateway submission.
      return result("uncertain");
    }
  } catch (error) { return apiError(error); }
}
