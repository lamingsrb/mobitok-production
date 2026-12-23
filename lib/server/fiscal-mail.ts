import { createHash } from "node:crypto";
import { z } from "zod";
import { requestWithDeadline } from "../request-deadline";
import { loadCalculusDraftConfig, readCalculusDocument, readCalculusLinkedDocuments } from "./calculus";
import { mejlPodesen, posalji, type IshodMejla } from "./mail";
import { observeOtp } from "./otp-observation";
import { getAdminClient, HttpError } from "./supabase";

const maxBytes = 2 * 1024 * 1024;
const uuid = z.uuid();
const documentId = z.string().regex(/^[1-9]\d{0,9}$/);
const fiscalNumber = z.string().regex(/^[A-Z0-9]{8}-[A-Z0-9]{8}-[1-9]\d{0,9}$/);
const reference = z.string().regex(/^MT-[A-Z0-9]{10}$/);
const timestamp = z.iso.datetime({ offset: true });
const candidate = z.object({
  order_id: uuid, reference, document_id: documentId, fiscal_number: fiscalNumber, fiscalized_at: timestamp,
});
const sendInput = z.strictObject({
  orderId: uuid, documentId, fiscalNumber, pdfBase64: z.string().min(4).max(Math.ceil(maxBytes / 3) * 4),
});
const money = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/))
  .transform(value => Math.round(Number(value) * 100));
const orderRecord = z.object({
  id: uuid, reference, demo: z.literal(false), status: z.enum(["received", "reviewing", "completed"]),
  currency: z.literal("RSD"), payment_method: z.enum(["cod", "card", "ips_qr"]), payment_status: z.enum(["unpaid", "paid"]),
  customer_email: z.email().max(254), total: money, delivery_fee_snapshot: money, payable_total: money, created_at: timestamp,
});
const exportRecord = z.object({ order_id: uuid, document_id: documentId, state: z.literal("exported") });
const fulfillmentRecord = z.object({
  order_id: uuid, fiscal_document_id: documentId, fiscal_number: fiscalNumber, fiscal_error: z.null(),
  fiscalized_at: timestamp, shipment_returned_at: z.null(),
  stage: z.enum(["awaiting_goods", "ready_to_pack", "packed", "fiscalized", "label_created", "shipped", "delivered"]),
});

type Candidate = z.infer<typeof candidate>;
type SendInput = z.infer<typeof sendInput>;
type Result = { status: "accepted" | "failed" | "unknown" };
type ValidatePdf = typeof import("./fiscal-pdf").validateFiscalPdf;

const unavailable = () => new HttpError(503, "Provera slanja fiskalnog računa trenutno nije dostupna.");
const stale = () => new HttpError(409, "Račun više nije spreman za slanje ili je slanje već evidentirano. Osvežite pregled porudžbina.");
const db = () => getAdminClient(AbortSignal.timeout(4000));

export async function getFiscalMailCandidates(actorId: string): Promise<{ ready: boolean; candidates: Candidate[] }> {
  if (!uuid.safeParse(actorId).success) throw new HttpError(403, "Potreban je administratorski pristup.");
  const result = await db().rpc("fiscal_mail_candidates", { p_actor_id: actorId });
  const rows = z.array(candidate).safeParse(result.data);
  if (result.error || !rows.success) throw unavailable();
  let ready = mejlPodesen();
  try { loadCalculusDraftConfig(); } catch { ready = false; }
  return { ready, candidates: rows.data };
}

async function readContext(expected: Candidate) {
  // Read only the original email from the order, never an account address or a request-supplied recipient.
  const client = db();
  const [order, exported, fulfillment] = await Promise.all([
    client.from("orders").select("id,reference,demo,status,created_at,currency,payment_method,payment_status,customer_email:customer->>email,total,delivery_fee_snapshot,payable_total")
      .eq("id", expected.order_id).maybeSingle(),
    client.from("calculus_order_exports").select("order_id,document_id,state").eq("order_id", expected.order_id).maybeSingle(),
    client.from("order_fulfillments").select("order_id,stage,fiscal_document_id,fiscal_number,fiscal_error,fiscalized_at,shipment_returned_at")
      .eq("order_id", expected.order_id).maybeSingle(),
  ]);
  if (order.error || exported.error || fulfillment.error) throw unavailable();
  const o = orderRecord.safeParse(order.data).data;
  const e = exportRecord.safeParse(exported.data).data;
  const f = fulfillmentRecord.safeParse(fulfillment.data).data;
  if (!o || !e || !f || o.id !== expected.order_id || e.order_id !== o.id || f.order_id !== o.id ||
    o.reference !== expected.reference || e.document_id !== expected.document_id || f.fiscal_document_id !== e.document_id ||
    f.fiscal_number !== expected.fiscal_number || Date.parse(f.fiscalized_at) !== Date.parse(expected.fiscalized_at) ||
    Date.parse(f.fiscalized_at) < Date.parse(o.created_at) || Date.parse(f.fiscalized_at) > Date.now() ||
    o.payable_total <= 0 || o.payable_total !== o.total + o.delivery_fee_snapshot ||
    (o.payment_method !== "cod" && o.payment_status !== "paid")) throw stale();
  return { email: o.customer_email, amount: o.payable_total / 100, method: o.payment_method };
}

async function checkInvoice(expected: Candidate, method: "cod" | "card" | "ips_qr") {
  const config = loadCalculusDraftConfig();
  const deadline = Date.now() + 18_000;
  const fa = await readCalculusDocument(config, expected.document_id, deadline).catch(() => { throw unavailable(); });
  if (!fa || fa.id !== expected.document_id || fa.reference !== expected.reference || !fa.number ||
    fa.prefix !== config.settings.documentTypes[method] || fa.status !== "B" || fa.stornoCode !== "R" ||
    !fa.fiscalKnown || fa.fiscalNumber !== expected.fiscal_number)
    throw new HttpError(409, "Calculus nije potvrdio važeću fakturu i fiskalni broj za ovu porudžbinu.");
  const links = await readCalculusLinkedDocuments(config, fa.id, deadline).catch(() => { throw unavailable(); });
  if (observeOtp(fa.id, links).status === "review")
    throw new HttpError(409, "Proverite vezane dokumente u Calculusu pre slanja fiskalnog računa.");
}

function outcome(result: IshodMejla): Result["status"] {
  if (result.sent) return uuid.safeParse(result.providerMessageId).success ? "accepted" : "unknown";
  // Positive rejections are distinct from a lost response, transport error, or idempotency conflict.
  return /^(?:HTTP (?:400|401|403|404|413|415|422)|nije-podesen|neispravan-kljuc-ponavljanja)$/.test(result.reason ?? "")
    ? "failed" : "unknown";
}

async function verifiedFiscalAttachment(actorId: string, input: SendInput, testValidator?: ValidatePdf) {
  if (testValidator && process.env.NODE_ENV !== "test") throw unavailable();
  const parsed = sendInput.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "Proverite podatke računa i PDF do 2 MB.");
  const { orderId, documentId, fiscalNumber, pdfBase64 } = parsed.data;
  const pdf = Buffer.from(pdfBase64, "base64");
  if (!pdf.length || pdf.length > maxBytes || pdf.toString("base64") !== pdfBase64)
    throw new HttpError(400, "PDF nije ispravno prenet ili je veći od 2 MB.");
  const { ready, candidates } = await getFiscalMailCandidates(actorId);
  if (!ready) throw unavailable();
  const matches = candidates.filter(row => row.order_id === orderId);
  const expected = matches[0];
  if (matches.length !== 1 || expected.document_id !== documentId || expected.fiscal_number !== fiscalNumber) throw stale();
  const { email, amount, method } = await readContext(expected);
  const validate = testValidator ?? (await import("./fiscal-pdf")).validateFiscalPdf;
  await validate(pdf, { fiscalNumber, amount });
  await checkInvoice(expected, method);
  return { orderId, documentId, fiscalNumber, expected, email, amount, pdf, pdfBase64 };
}

// A separate endpoint stops here. It cannot acquire a send ticket or invoke the mail provider.
export async function verifyFiscalAttachment(actorId: string, input: SendInput, testValidator?: ValidatePdf) {
  await verifiedFiscalAttachment(actorId, input, testValidator);
  return { verified: true, sent: false } as const;
}

export async function sendFiscalMail(
  actorId: string, input: SendInput, testValidator?: ValidatePdf,
  inbox?: { generation: string; lease: string },
): Promise<Result> {
  const { orderId, documentId, fiscalNumber, expected, email, amount, pdf, pdfBase64 } =
    await verifiedFiscalAttachment(actorId, input, testValidator);
  const message = {
    to: email, subject: "Fiskalni račun za porudžbinu " + expected.reference,
    text: "Zdravo,\n\nu prilogu je fiskalni račun za porudžbinu " + expected.reference + ".\n\nMOBITOK",
    html: '<div lang="sr"><p>Zdravo,</p><p>u prilogu je fiskalni račun za porudžbinu ' + expected.reference + '.</p><p>MOBITOK</p></div>',
    pdfAttachment: { filename: "Fiskalni-racun-" + expected.reference + ".pdf", content: pdfBase64 },
  };
  // The RPC rechecks eligibility and identity under lock. Only its first successful caller gets a ticket.
  const claim = await db().rpc(inbox ? "claim_inbox_mail" : "claim_fiscal_mail", {
    ...(inbox ? { p_generation: inbox.generation, p_lease: inbox.lease } : {}),
    p_actor_id: actorId, p_order_id: orderId, p_document_id: documentId, p_fiscal_number: fiscalNumber,
    p_reference: expected.reference, p_amount: amount, p_email: email, p_pdf_hash: createHash("sha256").update(pdf).digest("hex"),
  });
  if (claim.error) throw unavailable();
  if (claim.data === null) throw stale();
  const ticket = uuid.safeParse(claim.data).data;
  if (!ticket) throw unavailable();
  let status: Result["status"] = "unknown";
  let providerId: string | null = null;
  try {
    const result = await posalji(message, { idempotencyKey: "fiscal-receipt/" + ticket });
    status = outcome(result);
    if (status === "accepted") providerId = result.providerMessageId!;
  } catch { /* Leave ambiguous delivery for review. Never repeat a send. */ }
  try {
    const finished = await db().rpc("finish_fiscal_mail", {
      p_ticket: ticket, p_status: status, p_provider_id: providerId,
    });
    if (!finished.error && finished.data === true) return { status };
  } catch { /* The ledger might already have recorded this result. */ }
  return { status: "unknown" };
}

const pollJob = z.object({ ticket: uuid, provider_id: uuid });
const providerResponse = z.object({ object: z.literal("email"), id: uuid, last_event: z.string() });

async function readEvent(providerId: string, signal: AbortSignal) {
  const response = await fetch("https://api.resend.com/emails/" + providerId, {
    method: "GET", headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY },
    redirect: "error", cache: "no-store", signal,
  });
  // The response may include personal data and email contents. Only keep the verified status.
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > 65536) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > 65536) { await reader.cancel(); return null; }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const result = providerResponse.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8"))).data;
  if (!result || result.id !== providerId) return null;
  switch (result.last_event) {
    case "bounced": return "bounced";
    case "failed": case "suppressed": case "canceled": return "failed";
    case "delivered": case "opened": case "clicked": case "complained": return "delivered";
    case "queued": case "scheduled": case "sent": case "delivery_delayed": return "accepted";
    default: return null;
  }
}

/** Poll only previously accepted sends. This path cannot send, resend or load a PDF. */
export async function processFiscalMailDelivery(deadline: number): Promise<number> {
  if (!process.env.RESEND_API_KEY || !Number.isFinite(deadline) || deadline - Date.now() < 1500) return 0;
  const signal = AbortSignal.timeout(Math.min(15_000, Math.floor(deadline - Date.now())));
  const rpc = async (name: "fiscal_mail_poll" | "observe_fiscal_mail", args: Record<string, unknown>) =>
    requestWithDeadline(async child => {
      const result = await getAdminClient(child).rpc(name, args);
      return result.error ? null : result.data;
    }, { timeoutMs: 3000, signal }).catch(() => null);
  const jobs = z.array(pollJob).max(3).safeParse(await rpc("fiscal_mail_poll", { p_limit: 3 })).data;
  if (!jobs?.length) return 0;
  const seen = new Set<string>();
  let observed = 0;
  for (const { ticket, provider_id } of jobs) {
    if (signal.aborted || deadline - Date.now() < 500) break;
    if (seen.has(ticket) || seen.has(provider_id)) continue;
    seen.add(ticket); seen.add(provider_id);
    const status = await requestWithDeadline(child => readEvent(provider_id, child), { timeoutMs: 3500, signal }).catch(() => null);
    if (status && await rpc("observe_fiscal_mail", { p_ticket: ticket, p_provider_id: provider_id, p_status: status }) === true)
      observed++;
  }
  return observed;
}
