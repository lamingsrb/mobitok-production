import { getAdminClient, HttpError } from "./supabase";
import { inquireRaiffeisenAuthorization, matchingRaiffeisenXid } from "./raiffeisen-inquiry";
import { expectedRaiffeisenAttempt, paymentEventDigest, type PaymentAttemptRow } from "./payments";
import { RAIFFEISEN_CURRENCY, RAIFFEISEN_DELAY, type RaiffeisenNotification } from "./raiffeisen-protocol";

type BankIdentity = Pick<PaymentAttemptRow, "provider_reference" | "bank_status_code" | "approval_code">;
type VerifiedEvent = { eventKey: string; digest: string; xid: string; approvalCode: string; tranCode: string };

function verifiedReference(row: BankIdentity, event: VerifiedEvent) {
  if (row.bank_status_code !== "000" || event.tranCode !== "000") return event.xid;
  if (!row.provider_reference || !matchingRaiffeisenXid(row.provider_reference, event.xid) ||
      row.approval_code !== event.approvalCode) throw new HttpError(400, "Conflicting bank confirmation");
  return row.provider_reference;
}

// All values come from the frozen attempt and either the verified notify
// signature or the pair of independently verified inquiry responses.
export async function persistVerifiedCardEvent(row: PaymentAttemptRow, event: VerifiedEvent): Promise<boolean> {
  const db = getAdminClient(AbortSignal.timeout(5000));
  const apply = (reference: string) => db.rpc("apply_card_payment_notification", {
    p_attempt_id: row.id, p_nonce: row.nonce, p_event_key: event.eventKey,
    p_outcome: event.tranCode === "000" ? "authorized" : "failed",
    p_amount_minor: Number(row.amount_minor), p_currency: row.currency,
    p_gateway_order_id: row.gateway_order_id, p_merchant_id: row.merchant_id, p_terminal_id: row.terminal_id,
    p_provider_reference: reference, p_response_digest: event.digest,
    p_bank_status_code: event.tranCode, p_approval_code: event.approvalCode || null,
  });
  let saved = await apply(verifiedReference(row, event));
  if (saved.error?.message === "PAYMENT_CONTEXT_MISMATCH" && !row.provider_reference && event.tranCode === "000") {
    // A concurrent notification and inquiry can read the same pending attempt
    // and race to store the short and full XID. Reuse the winner's reference
    // only after an exact approval match. The RPC rechecks all other fields.
    const current = await db.from("payment_attempts").select("provider_reference,bank_status_code,approval_code")
      .eq("id", row.id).eq("nonce", row.nonce).maybeSingle();
    if (!current.error && current.data?.bank_status_code === "000" && current.data.provider_reference !== event.xid)
      saved = await apply(verifiedReference(current.data, event));
  }
  if (saved.error || typeof saved.data?.reversalRequired !== "boolean")
    throw new HttpError(503, "Payment confirmation unavailable");
  return saved.data.reversalRequired;
}

function matchesPendingAttempt(row: PaymentAttemptRow, message: RaiffeisenNotification): boolean {
  const expected = expectedRaiffeisenAttempt(row);
  return row.status === "pending" && Date.parse(row.expires_at) > Date.now() &&
    !row.reversal_required && !row.provider_reference && !row.approval_code && !row.response_digest &&
    message.TranCode === "000" && message.Delay === RAIFFEISEN_DELAY && message.Currency === RAIFFEISEN_CURRENCY &&
    message.MerchantID === expected.merchantId && message.TerminalID === expected.terminalId &&
    message.OrderID === expected.orderId && message.SD === expected.sessionData &&
    message.PurchaseTime === expected.purchaseTime && message.TotalAmount === String(expected.amountMinor) &&
    (message.XID.length === 15 || message.XID.length === 20);
}

// Untrusted notify fields can only veto a recovery. No field of that message
// goes into the bank queries, payment event, or proof of the reservation.
export async function recoverVerifiedAuthorization(row: PaymentAttemptRow, message?: RaiffeisenNotification) {
  if (row.test_mode || row.environment !== "production" || !row.order_id || !row.gateway_opened_at ||
      row.bank_status_code || !["pending", "expired"].includes(row.status) ||
      Date.parse(row.expires_at) <= Date.now() - 3_600_000) return null;
  if (message) {
    if (!matchesPendingAttempt(row, message)) return null;
  } else if (row.last_inquiry_at && Date.parse(row.last_inquiry_at) > Date.now() - 15_000) return null;
  const claim = await getAdminClient(AbortSignal.timeout(3000)).rpc(
    message ? "claim_card_notify_inquiry" : "claim_card_inquiry", { p_attempt_id: row.id, p_nonce: row.nonce },
  );
  if (claim.error) throw new HttpError(503, "Payment inquiry unavailable");
  if (claim.data !== true) return null;
  const authorization = await inquireRaiffeisenAuthorization(row);
  if (!authorization || (message && (!matchingRaiffeisenXid(authorization.xid, message.XID) ||
      authorization.approvalCode !== message.ApprovalCode))) return null;
  const openedAt = Date.parse(row.gateway_opened_at), authorizedAt = Date.parse(authorization.authorizedAt);
  if (!(authorizedAt >= openedAt - 1000 && authorizedAt <= Date.now() + 60_000)) return null;
  const reversalRequired = await persistVerifiedCardEvent(row, {
    eventKey: "inquiry:" + paymentEventDigest(authorization.xid + ":" + authorization.digest),
    xid: authorization.xid, digest: authorization.digest, tranCode: "000", approvalCode: authorization.approvalCode,
  });
  return { authorization, reversalRequired };
}

// An unsigned browser return can never set the outcome. Inquiries use the frozen
// database context, not any browser-supplied bank fields or transaction result.
export async function recoverCardAuthorization(row: PaymentAttemptRow): Promise<boolean> {
  try { return Boolean(await recoverVerifiedAuthorization(row)); }
  catch {
    // Keep the current status readable on a temporary service failure.
    console.error("card_inquiry_persistence_failed");
    return false;
  }
}

export async function reconcileOutstandingCards(): Promise<number> {
  const now = Date.now();
  const before = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  const { data, error } = await getAdminClient(AbortSignal.timeout(4000)).from("payment_attempts")
    .select("id,order_id,nonce,gateway_order_id,merchant_id,terminal_id,amount_minor,currency,purchase_time,expires_at,status,environment,test_mode,provider_reference,bank_status_code,approval_code,response_digest,reversal_required,gateway_opened_at,last_inquiry_at")
    .eq("environment", "production").eq("test_mode", false).is("bank_status_code", null)
    .lt("gateway_opened_at", before(30)).gt("expires_at", before(3600))
    .or(`and(status.eq.pending,or(last_inquiry_at.is.null,last_inquiry_at.lt.${before(45)})),and(status.eq.expired,or(last_inquiry_at.is.null,last_inquiry_at.lt.${before(600)}))`)
    .order("status", { ascending: false }).order("last_inquiry_at", { nullsFirst: true }).limit(6);
  if (error) throw new Error("Card inquiry unavailable");
  const results = await Promise.all((data ?? []).map(row => recoverCardAuthorization(row as PaymentAttemptRow)));
  return results.filter(Boolean).length;
}
