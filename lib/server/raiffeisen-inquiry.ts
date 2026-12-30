import { sign, verify, X509Certificate } from "node:crypto";
import { z } from "zod";
import { requestWithDeadline } from "../request-deadline";
import { readPaymentBody } from "./payment-body";
import { expectedRaiffeisenAttempt, matchingPaymentConfig, paymentEventDigest, type PaymentAttemptRow } from "./payments";
import { RAIFFEISEN_CURRENCY } from "./raiffeisen-protocol";

export type RaiffeisenAuthorization = Readonly<{
  approvalCode: string; xid: string; digest: string; authorizedAt: string;
}>;

export type RaiffeisenTransaction = {
  state: "authorized" | "paid" | "voided" | "refunded";
  occurredAt: string; amountMinor: number; digest: string;
  operations: Array<{ type: string; at: string; amountMinor: number }>;
};

// Only the sanitized transaction may be returned to administration. The remaining
// fields are transient references for server-to-server requests to the original card.
export type RaiffeisenHistory = {
  transaction: RaiffeisenTransaction;
  approvalCode: string; rrn: string; xid: string;
};
const inquiryResult = z.object({
  results: z.array(z.object({
    tranCode: z.literal("000"), actionCode: z.literal("000"), comment: z.literal("Approved"),
    operType: z.enum(["PREAUTHORIZATION", "POSTAUTHORIZATION", "PURCHASE", "REVERSAL", "RETURN", "REFUND"]),
    currency: z.literal(RAIFFEISEN_CURRENCY),
    amount: z.number().int().positive(), approvalCode: z.string().regex(/^[A-Za-z0-9]{6}$/),
    rrn: z.string().regex(/^\d{12}$/),
    tranTime: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{1,3}$/),
  })).min(1).max(4),
});
const envelope = z.object({ header: z.string(), payload: z.string(), signature: z.string() });
const algorithm = z.strictObject({ alg: z.enum(["RS512", "RS256"]) });
const decode = (value: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(value);
const encodeJson = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
function decodePart(value: string) {
  const bytes = Buffer.from(value, "base64url");
  if (!value || bytes.toString("base64url") !== value) throw new Error("Invalid status response");
  return bytes;
}

function signedResult(text: string, certificate: string) {
  const { header, payload, signature } = envelope.parse(JSON.parse(text));
  const { alg } = algorithm.parse(JSON.parse(decode(decodePart(header))));
  const key = new X509Certificate(certificate).publicKey;
  if (!verify(alg === "RS512" ? "RSA-SHA512" : "RSA-SHA256", Buffer.from(header + "." + payload),
    key, decodePart(signature))) return null;
  return inquiryResult.parse(JSON.parse(decode(decodePart(payload)))).results;
}

const belgrade = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade", dateStyle: "short", timeStyle: "medium" });
function authorizationInstant(local: string, start: number, end: number): string | null {
  // Try both Serbian UTC offsets. Round-trip through the time zone to reject gaps,
  // invalid calendar days and ambiguous times inside the purchase window.
  const wallTime = Date.parse(local.padEnd(23, "0").replace(" ", "T") + "Z");
  const candidates = [1, 2].map(hours => wallTime - hours * 3_600_000)
    .filter(t => t >= start && t < end && belgrade.format(t) === local.slice(0, 19));
  return candidates.length === 1 ? new Date(candidates[0]).toISOString() : null;
}

function orderXid(text: string, expected: Record<string, string>): string | null {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const pos = line.indexOf("=");
    if (pos < 1) return null;
    const key = line.slice(0, pos).trim();
    if (key !== "XID" && !Object.hasOwn(expected, key)) continue;
    if (fields.has(key)) return null;
    fields.set(key, line.slice(pos + 1).trim());
  }
  for (const [key, value] of Object.entries(expected)) {
    if ((key === "TotalAmount" || key === "PurchaseTime") && !fields.has(key)) continue;
    if (fields.get(key) !== value) return null;
  }
  const xid = fields.get("XID");
  return xid && /^[A-Za-z0-9_-]{20}$/.test(xid) ? xid : null;
}

export function matchingRaiffeisenXid(first: string, second: string) {
  // The RBRS form inquiry uses the full 20-character XID. A signed notify can
  // carry its short form. Only accept the exact embedded ID at the known offset.
  if (first === second) return first.length > 0;
  const [full, short] = first.length > second.length ? [first, second] : [second, first];
  return /^[A-Za-z0-9]{11}-[A-Za-z0-9]{6}-[A-Za-z0-9]$/.test(full) && full.slice(3, 18) === short;
}

function verifiedOperations(results: z.infer<typeof inquiryResult>["results"], amountMinor: number,
  start: number, end: number, onlyAuthorization: boolean) {
  const hold = results.find(r => r.operType === "PREAUTHORIZATION");
  if (!hold || (onlyAuthorization && results.length !== 1)) return null;
  if (results.some(r => r.amount !== amountMinor || r.approvalCode !== hold.approvalCode || r.rrn !== hold.rrn)) return null;
  const authorizedAt = authorizationInstant(hold.tranTime, start, end);
  if (!authorizedAt) return null;
  const latest = Date.now() + 60_000;
  if (!onlyAuthorization && Date.parse(authorizedAt) >= latest) return null;
  let state: RaiffeisenTransaction["state"] = "authorized";
  const operations: RaiffeisenTransaction["operations"] = [{ type: hold.operType, at: authorizedAt, amountMinor }];
  const post = results.find(r => r.operType === "POSTAUTHORIZATION");
  const purchase = results.find(r => r.operType === "PURCHASE");
  // RBRS records both completion entries at the same instant. An isolated
  // PURCHASE or POSTAUTHORIZATION does not prove settlement of this hold.
  if (post && purchase) {
    const at = authorizationInstant(post.tranTime, Date.parse(authorizedAt), latest);
    if (!at || at !== authorizationInstant(purchase.tranTime, Date.parse(authorizedAt), latest)) return null;
    operations.push({ type: post.operType, at, amountMinor }, { type: purchase.operType, at, amountMinor });
    state = "paid";
  }
  const reversal = results.find(r => ["REVERSAL", "RETURN", "REFUND"].includes(r.operType));
  if (reversal) {
    if (!purchase && reversal.operType === "RETURN") return null;
    const at = authorizationInstant(reversal.tranTime, Date.parse(operations.at(-1)!.at), latest);
    if (!at) return null;
    operations.push({ type: reversal.operType, at, amountMinor });
    state = purchase ? "refunded" : "voided";
  }
  if (operations.length !== results.length) return null;
  return { hold, state, operations, occurredAt: operations.at(-1)!.at };
}

/** The signed result lacks an order ID. The form result lacks a signature.
 * Both checks are required to bind the result to the original order.
 * Never persist raw replies, email, RRN or card details. A failed inquiry changes nothing.
 */
export async function readRaiffeisenHistory(row: PaymentAttemptRow, onlyAuthorization = false): Promise<RaiffeisenHistory | null> {
  try {
    if (row.test_mode || row.environment !== "production" || !row.order_id) return null;
    const config = matchingPaymentConfig(row);
    const attempt = expectedRaiffeisenAttempt(row);
    const start = Date.parse(row.purchase_time), end = Date.parse(row.expires_at);
    if (!(start < end) || !Number.isSafeInteger(attempt.amountMinor) || attempt.amountMinor <= 0) return null;
    const query = {
      MerchantID: attempt.merchantId, TerminalID: attempt.terminalId, Currency: RAIFFEISEN_CURRENCY,
      TotalAmount: String(attempt.amountMinor), OrderID: attempt.orderId, PurchaseTime: attempt.purchaseTime,
    };
    const header = encodeJson({ alg: "RS256" }), payload = encodeJson(query);
    const signature = sign("RSA-SHA256", Buffer.from(header + "." + payload), config.privateKeyPem).toString("base64url");
    return await requestWithDeadline(async signal => {
      const post = async (contentType: string, body: string) => {
        const response = await fetch(config.statusUrl, {
          method: "POST", signal, redirect: "error", cache: "no-store",
          headers: { "Content-Type": contentType }, body,
        });
        if (response.status !== 200 || response.redirected) throw new Error("Status unavailable");
        return decode(await readPaymentBody(response));
      };
      const signed = await post("application/json", JSON.stringify({ header, payload, signature }));
      const results = signedResult(signed, config.gatewayCertificatePem);
      if (!results) return null;
      const history = verifiedOperations(results, attempt.amountMinor, start, end, onlyAuthorization);
      if (!history) return null;
      const { hold, state, operations, occurredAt } = history;
      if (row.approval_code != null && row.approval_code !== hold.approvalCode) return null;
      const text = await post("application/x-www-form-urlencoded", new URLSearchParams(query).toString());
      const xid = orderXid(text, { ...query, RRN: hold.rrn, ApprovalCode: hold.approvalCode, TranCode: hold.tranCode });
      if (!xid || (row.provider_reference != null && !matchingRaiffeisenXid(xid, row.provider_reference))) return null;
      return { approvalCode: hold.approvalCode, rrn: hold.rrn, xid, transaction: {
        state, operations, occurredAt, amountMinor: hold.amount, digest: paymentEventDigest(signed),
      } };
    }, { timeoutMs: 5_000 });
  } catch { return null; }
}

/** Only a single original authorization can recover a missing direct notification. */
export async function inquireRaiffeisenAuthorization(row: PaymentAttemptRow): Promise<RaiffeisenAuthorization | null> {
  const history = await readRaiffeisenHistory(row, true);
  if (!history) return null;
  const { approvalCode, xid, transaction } = history;
  return { approvalCode, xid, authorizedAt: transaction.occurredAt, digest: transaction.digest };
}
