import { loadRaiffeisenVerificationConfig } from "./payment-config";
import { getAdminClient, HttpError } from "./supabase";
import { expectedRaiffeisenAttempt, paymentEventDigest, type PaymentAttemptRow } from "./payments";
import { createRaiffeisenNotifyResponse, parseRaiffeisenNotification, raiffeisenNotificationSignatureData,
  RAIFFEISEN_CURRENCY, RAIFFEISEN_DELAY, verifyRaiffeisenNotification } from "./raiffeisen-protocol";
import { persistVerifiedCardEvent, recoverVerifiedAuthorization } from "./raiffeisen-recovery";

/** A reservation needs either a verified notification or independent signed
 * bank evidence. A browser return is never evidence of payment. */
export async function applyRaiffeisenNotification(body: Uint8Array, contentType: string): Promise<string> {
  // Distinguish integration failures without ever logging bank payloads or identifiers.
  let message;
  try { message = parseRaiffeisenNotification(body, contentType); }
  catch (error) { console.warn("card_notify_invalid_form"); throw error; }
  const db = getAdminClient(AbortSignal.timeout(12_000));
  const { data: attempt, error: lookupError } = await db.from("payment_attempts").select("*")
    .eq("nonce", message.SD).eq("gateway_order_id", message.OrderID)
    .eq("merchant_id", message.MerchantID).eq("terminal_id", message.TerminalID).maybeSingle();
  if (lookupError) throw new HttpError(503, "Payment service unavailable");
  if (!attempt) {
    console.warn("card_notify_unmatched_attempt");
    throw new HttpError(400, "Invalid notification");
  }
  const row = attempt as PaymentAttemptRow;
  const config = loadRaiffeisenVerificationConfig(row.environment);
  if (row.merchant_id !== config.merchantId || row.terminal_id !== config.terminalId) throw new HttpError(503, "Payment verification unavailable");
  const expected = expectedRaiffeisenAttempt(row);
  let verified;
  try { verified = verifyRaiffeisenNotification(message, expected, config.gatewayCertificatePem); }
  catch (error) {
    // Retain the failed check, never the underlying fields or customer data.
    const reason = Number(message.TotalAmount) !== expected.amountMinor ? "amount"
      : message.PurchaseTime !== expected.purchaseTime ? "purchase_time" : "signature_or_key";
    console.warn("card_notify_verification_failed", reason);
    const recovery = await recoverVerifiedAuthorization(row, message);
    if (!recovery) throw error;
    const { authorization, reversalRequired } = recovery;
    console.info(reversalRequired ? "card_notify_inquiry_review_required" : "card_notify_inquiry_confirmed");
    // Reply in the same XID format used by the bank, deriving both possible
    // representations exclusively from the independently confirmed full XID.
    const xid = message.XID.length === 15 ? authorization.xid.slice(3, 18) : authorization.xid;
    return createRaiffeisenNotifyResponse({
      ...expected, xid, totalAmount: String(expected.amountMinor), currency: RAIFFEISEN_CURRENCY,
      delay: RAIFFEISEN_DELAY, status: "authorized", tranCode: "000", approvalCode: authorization.approvalCode,
    }, reversalRequired ? "reverse" : "approve", reversalRequired ? "Order no longer payable" : "ok");
  }
  const signedData = raiffeisenNotificationSignatureData(message);
  const reversalRequired = await persistVerifiedCardEvent(row, {
    eventKey: paymentEventDigest(signedData), digest: paymentEventDigest(signedData + "\n" + message.Signature),
    tranCode: verified.tranCode, approvalCode: verified.approvalCode, xid: verified.xid,
  });
  return createRaiffeisenNotifyResponse(verified, reversalRequired ? "reverse" : "approve",
    reversalRequired ? "Order no longer payable" : "ok");
}
