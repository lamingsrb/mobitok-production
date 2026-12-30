import { sign } from "node:crypto";
import { requestWithDeadline } from "../request-deadline";
import { readPaymentBody } from "./payment-body";
import { expectedRaiffeisenAttempt, matchingPaymentConfig, paymentEventDigest, type PaymentAttemptRow } from "./payments";
import { readRaiffeisenHistory, type RaiffeisenHistory, type RaiffeisenTransaction } from "./raiffeisen-inquiry";
import { RAIFFEISEN_CURRENCY, raiffeisenRequestSignatureData } from "./raiffeisen-protocol";

export type { RaiffeisenTransaction };
type Operation = "captured" | "refunded";
export type RaiffeisenOperationResult = {
  outcome: "confirmed" | "blocked" | "rejected" | "unknown";
  bankCode?: string; digest?: string; proof?: RaiffeisenTransaction;
};

const sevenDays = 168 * 3_600_000;
// RBRS table 8 and UPC capture errors. Replay, communication errors, duplicate
// settlement, and an unrecognized response all require manual reconciliation.
const definitiveRejections = new Set([
  "401", "402", "404", "405", "406", "407", "411", "430", "438", "506", "508", "509", "510",
]);

export async function inspectRaiffeisenTransaction(row: PaymentAttemptRow): Promise<RaiffeisenTransaction | null> {
  return (await readRaiffeisenHistory(row))?.transaction ?? null;
}

function operationRequest(row: PaymentAttemptRow, operation: Operation, original: RaiffeisenHistory) {
  const config = matchingPaymentConfig(row);
  if (config.environment !== "production" || !config.certificateRegistered || !config.productionApproved) return null;
  const attempt = expectedRaiffeisenAttempt(row);
  raiffeisenRequestSignatureData(attempt); // Validate the same identifiers and signature grammar as checkout.
  const amount = String(attempt.amountMinor);
  // RBRS Shop Gateway Interface, "Reversal": preserve the original session
  // data. There is no Delay field in this request. No alternate signature retry.
  const data = [attempt.merchantId, attempt.terminalId, attempt.purchaseTime, attempt.orderId,
    RAIFFEISEN_CURRENCY, amount, attempt.sessionData, original.approvalCode, original.rrn, amount, ""].join(";");
  const signature = sign(config.requestDigest, Buffer.from(data), config.privateKeyPem).toString("base64");
  const body = new URLSearchParams({
    MerchantID: attempt.merchantId, TerminalID: attempt.terminalId, PurchaseTime: attempt.purchaseTime,
    OrderID: attempt.orderId, Currency: RAIFFEISEN_CURRENCY, TotalAmount: amount, SD: attempt.sessionData,
    ApprovalCode: original.approvalCode, RRN: original.rrn,
    [operation === "captured" ? "PostauthorizationAmount" : "RefundAmount"]: amount, Signature: signature,
  });
  const url = new URL(operation === "captured" ? "capture" : "repayment", config.gatewayUrl);
  return { url: url.href, body: body.toString() };
}

// The gateway may return key=value lines or a form with hidden inputs. Treat
// these as an acknowledgement only. Never render HTML or follow its action.
function acknowledgement(text: string, row: PaymentAttemptRow): string | null {
  const fields = new Map<string, string>();
  if (text.trimStart().startsWith("<")) {
    for (const input of text.matchAll(/<input\s+([^<>]+)>/gi)) {
      const attrs = new Map<string, string>();
      for (const attr of input[1].matchAll(/(?:^|\s)(\w+)\s*=\s*(["'])([^"']*)\2/g)) {
        const key = attr[1].toLowerCase();
        if (attrs.has(key)) return null;
        attrs.set(key, attr[3]);
      }
      const name = attrs.get("name"), value = attrs.get("value");
      if (!name || value === undefined || attrs.get("type")?.toLowerCase() !== "hidden" || fields.has(name)) return null;
      fields.set(name, value);
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const pos = line.indexOf("=");
      const name = line.slice(0, pos).trim();
      if (pos < 1 || fields.has(name)) return null;
      fields.set(name, line.slice(pos + 1).trim());
    }
  }
  if (fields.get("MerchantID") !== row.merchant_id || fields.get("TerminalID") !== row.terminal_id) return null;
  if (fields.has("OrderID") && fields.get("OrderID") !== row.gateway_order_id) return null;
  const code = fields.get("TranCode");
  return code && /^\d{3}$/.test(code) && !(code === "000" && fields.get("ERROR")) ? code : null;
}

function retainsOriginal(before: RaiffeisenHistory, after: RaiffeisenHistory) {
  return before.rrn === after.rrn && before.approvalCode === after.approvalCode && before.xid === after.xid &&
    before.transaction.operations.every((entry, index) => {
      const next = after.transaction.operations[index];
      return next?.type === entry.type && next.at === entry.at && next.amountMinor === entry.amountMinor;
    });
}

/** Caller holds a durable database claim for this attempt. One money POST at
 * most, even on timeout. Only a new, independently verified history can confirm.
 */
export async function executeRaiffeisenOperation(
  row: PaymentAttemptRow, operation: Operation,
): Promise<RaiffeisenOperationResult> {
  const capture = operation === "captured";
  if (!row.provider_reference || !row.response_digest || row.bank_status_code !== "000" ||
      !row.approval_code || (operation !== "refunded" && !capture) ||
      (capture ? row.status !== "authorized" || row.reversal_required :
        row.status !== "paid" && row.status !== "refund_pending")) return { outcome: "blocked" };
  const before = await readRaiffeisenHistory(row);
  if (!before) return { outcome: "blocked" };
  const blocked = { outcome: "blocked", digest: before.transaction.digest } as const;
  // The window starts at the verified reservation or settlement, not checkout.
  const start = Date.parse(before.transaction.occurredAt);
  if (before.transaction.state !== (capture ? "authorized" : "paid") ||
      !(Date.now() < start + sevenDays)) return blocked;
  let request: ReturnType<typeof operationRequest>;
  try { request = operationRequest(row, operation, before); }
  catch { return blocked; }
  if (!request) return blocked;
  const { url, body } = request;

  const sentAt = Date.now();
  let digest: string | undefined, bankCode: string | null = null;
  try {
    const reply = await requestWithDeadline(async signal => {
      const response = await fetch(url, {
        method: "POST", signal, redirect: "error", cache: "no-store",
        headers: { "Content-Type": "application/x-www-form-urlencoded" }, body,
      });
      if (response.status !== 200 || response.redirected) throw new Error("Gateway response unavailable");
      return new TextDecoder("utf-8", { fatal: true }).decode(await readPaymentBody(response));
    }, { timeoutMs: 8_000 });
    digest = paymentEventDigest(reply);
    bankCode = acknowledgement(reply, row);
  } catch { /* A timeout can occur after the bank has accepted the request. */ }

  const after = await readRaiffeisenHistory(row);
  const unknown = { outcome: "unknown", digest } as const;
  if (!bankCode || !after || !retainsOriginal(before, after)) return unknown;
  const proof = after.transaction;
  if (bankCode !== "000") {
    if (definitiveRejections.has(bankCode) && proof.state === before.transaction.state)
      return { outcome: "rejected", bankCode, digest };
    return unknown;
  }
  if (proof.state !== (capture ? "paid" : "refunded") || Date.parse(proof.occurredAt) < sentAt - 60_000) return unknown;
  return { outcome: "confirmed", bankCode, digest: proof.digest, proof };
}
