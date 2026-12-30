import { sign, verify, X509Certificate } from "node:crypto";
import { z } from "zod";
import { requestWithDeadline } from "../request-deadline";
import { readPaymentBody } from "./payment-body";
import { expectedRaiffeisenAttempt, matchingPaymentConfig, paymentEventDigest, type PaymentAttemptRow } from "./payments";
import { RAIFFEISEN_CURRENCY } from "./raiffeisen-protocol";

export type RaiffeisenAuthorization = Readonly<{
  approvalCode: string; xid: string; digest: string; authorizedAt: string;
}>;

// A subsequent capture, cancellation or refund makes the history ambiguous for automatic recovery.
const inquiryResult = z.object({
  results: z.tuple([z.object({
    tranCode: z.literal("000"), actionCode: z.literal("000"), comment: z.literal("Approved"),
    operType: z.literal("PREAUTHORIZATION"), currency: z.literal(RAIFFEISEN_CURRENCY),
    amount: z.number().int().positive(), approvalCode: z.string().regex(/^[A-Za-z0-9]{6}$/),
    rrn: z.string().regex(/^\d{12}$/),
    tranTime: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{1,3}$/),
  })]),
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
  return inquiryResult.parse(JSON.parse(decode(decodePart(payload)))).results[0];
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

/** Read-only recovery when the direct notification did not arrive. Neither response alone
 * is sufficient: the signed result lacks an order ID, the form result lacks a signature.
 * Never persist raw replies, email, RRN or card details. A failed inquiry changes nothing.
 */
export async function inquireRaiffeisenAuthorization(row: PaymentAttemptRow): Promise<RaiffeisenAuthorization | null> {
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
      const result = signedResult(signed, config.gatewayCertificatePem);
      if (!result || result.amount !== attempt.amountMinor) return null;
      const authorizedAt = authorizationInstant(result.tranTime, start, end);
      if (!authorizedAt) return null;
      const text = await post("application/x-www-form-urlencoded", new URLSearchParams(query).toString());
      const xid = orderXid(text, { ...query, RRN: result.rrn, ApprovalCode: result.approvalCode, TranCode: result.tranCode });
      if (!xid || (row.provider_reference && xid !== row.provider_reference)) return null;
      return { approvalCode: result.approvalCode, xid, authorizedAt, digest: paymentEventDigest(signed) };
    }, { timeoutMs: 5_000 });
  } catch { return null; }
}
