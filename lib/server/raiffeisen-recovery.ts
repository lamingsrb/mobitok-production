import { getAdminClient } from "./supabase";
import { inquireRaiffeisenAuthorization } from "./raiffeisen-inquiry";
import { paymentEventDigest, type PaymentAttemptRow } from "./payments";

// An unsigned browser return can never set the outcome. Inquiries use the frozen
// database context, not any browser-supplied bank fields or transaction result.
export async function recoverCardAuthorization(row: PaymentAttemptRow): Promise<boolean> {
  if (row.test_mode || row.environment !== "production" || !row.order_id || !row.gateway_opened_at ||
    row.bank_status_code || !["pending", "expired"].includes(row.status) ||
    Date.parse(row.expires_at) <= Date.now() - 3_600_000 ||
    (row.last_inquiry_at && Date.parse(row.last_inquiry_at) > Date.now() - 15_000)) return false;
  try {
    const claim = await getAdminClient(AbortSignal.timeout(3000)).rpc("claim_card_inquiry", {
      p_attempt_id: row.id, p_nonce: row.nonce,
    });
    if (claim.error) throw new Error();
    if (claim.data !== true) return false;
    const authorization = await inquireRaiffeisenAuthorization(row);
    if (!authorization) return false;
    // The same order/attempt locks, replay checks and unique outbox entry as
    // notify. Closed orders stay closed, with review_required for staff.
    const { data, error } = await getAdminClient(AbortSignal.timeout(5000)).rpc("apply_card_payment_notification", {
      p_attempt_id: row.id, p_nonce: row.nonce,
      p_event_key: "inquiry:" + paymentEventDigest(authorization.xid + ":" + authorization.digest),
      p_outcome: "authorized", p_amount_minor: Number(row.amount_minor), p_currency: row.currency,
      p_gateway_order_id: row.gateway_order_id, p_merchant_id: row.merchant_id, p_terminal_id: row.terminal_id,
      p_provider_reference: authorization.xid, p_response_digest: authorization.digest,
      p_bank_status_code: "000", p_approval_code: authorization.approvalCode,
    });
    if (error || !data || typeof data.reversalRequired !== "boolean") throw new Error();
    return true;
  } catch {
    // Keep the current status readable on a temporary service failure.
    console.error("card_inquiry_persistence_failed");
    return false;
  }
}

export async function reconcileOutstandingCards(): Promise<number> {
  const now = Date.now();
  const before = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  const { data, error } = await getAdminClient(AbortSignal.timeout(4000)).from("payment_attempts")
    .select("id,order_id,nonce,gateway_order_id,merchant_id,terminal_id,amount_minor,currency,purchase_time,expires_at,status,environment,test_mode,provider_reference,bank_status_code,gateway_opened_at,last_inquiry_at")
    .eq("environment", "production").eq("test_mode", false).is("bank_status_code", null)
    .lt("gateway_opened_at", before(30)).gt("expires_at", before(3600))
    .or(`and(status.eq.pending,or(last_inquiry_at.is.null,last_inquiry_at.lt.${before(45)})),and(status.eq.expired,or(last_inquiry_at.is.null,last_inquiry_at.lt.${before(600)}))`)
    .order("status", { ascending: false }).order("last_inquiry_at", { nullsFirst: true }).limit(6);
  if (error) throw new Error("Card inquiry unavailable");
  const results = await Promise.all((data ?? []).map(row => recoverCardAuthorization(row as PaymentAttemptRow)));
  return results.filter(Boolean).length;
}
