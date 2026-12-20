import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { z } from "zod";
import { getAdminClient, HttpError } from "./supabase";
import { rateLimit } from "./http";
import { sendFiscalMail } from "./fiscal-mail";
import { processFiscalChecks } from "./fiscal-tracking";

const generation = z.uuid();
const pfr = z.string().regex(/^[A-Z0-9]{8}-[A-Z0-9]{8}-[1-9]\d{0,9}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const access = z.object({ generation, actor_id: z.uuid(), mode: z.enum(["test", "live"]) });
const pending = z.object({
  actor_id: z.uuid(), generation, lease: z.uuid(), payload: z.string().max(2_796_400), digest,
  order_id: z.uuid(), document_id: z.string().regex(/^[1-9]\d{0,9}$/), fiscal_number: pfr,
});
const settings = z.object({
  mode: z.enum(["off", "test", "live"]), generation: generation.nullable(),
  tested_at: z.string().nullable(), last_seen_at: z.string().nullable(),
  last_result: z.enum(["tested", "invalid", "unavailable", "queued", "duplicate", "full"]).nullable(),
  pending: z.number().int().nonnegative(),
  recent: z.array(z.object({
    fiscal_number: pfr.nullable(), updated_at: z.string(),
    status: z.enum(["queued", "retry", "submitted", "review", "expired"]),
  })).max(12),
});
export const inboxChange = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), generation: generation.nullish() }),
  z.strictObject({ action: z.literal("enable"), generation }),
  z.strictObject({ action: z.literal("revoke"), generation }),
]);
const maxBytes = 2 * 1024 * 1024;
const db = () => getAdminClient(AbortSignal.timeout(6500));
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const busy = () => new HttpError(503, "Prijem računa je privremeno nedostupan.");
const denied = () => new HttpError(401, "Proverite pristup za kasu.");
const badPdf = () => new HttpError(422, "Pošaljite jedan originalni fiskalni PDF sa čitljivim QR kodom, do 2 MB.");

export async function inboxSettings(actor: string, change?: z.infer<typeof inboxChange>) {
  const password = change?.action === "create" ? randomBytes(32).toString("base64url") : null;
  const answer = await db().rpc("fiscal_inbox_settings", {
    p_actor_id: actor, p_action: change?.action ?? "status",
    p_generation: change?.generation ?? null, p_hash: password ? hash(password) : null,
  });
  if (answer.error?.message === "INBOX_TEST_REQUIRED")
    throw new HttpError(409, "Prvo pošaljite ispravan probni PDF iz kase.");
  if (answer.error?.message === "INBOX_GENERATION_CHANGED" || answer.error?.message === "INVALID_INBOX_SETTINGS")
    throw new HttpError(409, "Veza je promenjena. Osvežite podatke o kasi.");
  const result = settings.safeParse(answer.data);
  if (answer.error || !result.success) throw busy();
  // Only a newly generated password is ever disclosed, only to the creating admin.
  return { ...result.data, ...(password ? { password } : {}) };
}

async function authenticate(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const basic = /^Basic ([a-zA-Z0-9+/]{68}={0,2})$/i.exec(header);
  if (!basic) throw denied();
  const raw = Buffer.from(basic[1], "base64");
  if (raw.toString("base64") !== basic[1] || !/^mobitok:[a-zA-Z0-9_-]{43}$/.test(raw.toString("utf8"))) throw denied();
  const proof = hash(raw.subarray(8));
  const result = await db().rpc("fiscal_inbox_access", { p_hash: proof });
  if (result.error) throw busy();
  const identity = access.safeParse(result.data);
  if (!identity.success) throw denied();
  return { proof, ...identity.data };
}

// PDFCreator sends the document directly. Never honor a supplied path, URL, order ID or recipient.
async function uploadedPdf(request: Request) {
  const type = request.headers.get("content-type") ?? "";
  const multipart = /^multipart\/form-data\s*;/i.test(type);
  if (!multipart && !/^(?:application\/(?:pdf|octet-stream)|binary\/octet-stream)(?:\s*;|$)/i.test(type)) throw badPdf();
  const limit = maxBytes + (multipart ? 16384 : 0);
  if (!request.body || Number(request.headers.get("content-length")) > limit) throw badPdf();
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > limit) { await reader.cancel(); throw badPdf(); }
      parts.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const body = Buffer.concat(parts);
  if (!multipart) return body;
  const form = await new Response(body, { headers: { "content-type": type } }).formData().catch(() => null);
  if (!form) throw badPdf();
  const files = [...form.values()].filter((value): value is File => typeof value !== "string");
  if (files.length !== 1 || files[0].size > maxBytes) throw badPdf();
  return Buffer.from(await files[0].arrayBuffer());
}

// A fresh per-generation key derived in a dedicated context. Never stored in the database.
// The PFR number and hash are authenticated together with the ciphertext.
function key(id: string) {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret || secret.length < 32) throw busy();
  return Buffer.from(hkdfSync("sha256", secret, id, "mobitok/fiscal-inbox/pdf/v1", 32));
}
function seal(pdf: Buffer, id: string, number: string, sha: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(id), iv);
  cipher.setAAD(Buffer.from([id, number, sha].join("/")));
  const encrypted = Buffer.concat([cipher.update(pdf), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}
function open(job: z.infer<typeof pending>) {
  const bytes = Buffer.from(job.payload, "base64");
  if (bytes.length <= 28 || bytes.length > maxBytes + 28 || bytes.toString("base64") !== job.payload) throw badPdf();
  const decipher = createDecipheriv("aes-256-gcm", key(job.generation), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from([job.generation, job.fiscal_number, job.digest].join("/")));
  decipher.setAuthTag(bytes.subarray(12, 28));
  const pdf = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
  if (hash(pdf) !== job.digest) throw badPdf();
  return pdf;
}

export async function receiveFiscalPdf(request: Request) {
  if (!request.headers.has("authorization") || request.headers.has("origin") || request.headers.has("sec-fetch-site")) throw denied();
  await rateLimit(request, "inbox-access", 200);
  const device = await authenticate(request);
  await rateLimit(request, "inbox-upload", 80, device.actor_id);
  async function record(result: "invalid" | "unavailable" | "tested" | "queued", input?: { pdf: Buffer; number: string }) {
    const sha = input && hash(input.pdf);
    const reply = await db().rpc("fiscal_inbox_receive", {
      p_generation: device.generation, p_mode: device.mode, p_hash: device.proof, p_result: result,
      p_fiscal_number: input?.number ?? null, p_digest: sha ?? null,
      p_payload: input && sha ? seal(input.pdf, device.generation, input.number, sha) : null,
    });
    if (reply.error || reply.data === "full") throw busy();
    if (reply.data === null) throw denied();
    if (reply.data !== result && !(result === "queued" && reply.data === "duplicate")) throw busy();
    return reply.data as string;
  }

  let pdf: Buffer, number: string;
  try {
    pdf = await uploadedPdf(request);
    const { inspectIncomingFiscalPdf } = await import("./fiscal-pdf");
    number = (await inspectIncomingFiscalPdf(pdf)).fiscalNumber;
    if (!pfr.safeParse(number).success) throw badPdf();
  } catch (error) {
    const invalid = error instanceof HttpError && error.status < 500;
    await record(invalid ? "invalid" : "unavailable");
    throw invalid ? badPdf() : busy();
  }

  if (device.mode === "test") {
    await record("tested");
    return { status: "tested" };
  }
  const status = await record("queued", { pdf, number });
  return { status, number: status === "queued" ? number : undefined };
}

async function take(number?: string) {
  const { data, error } = await db().rpc("fiscal_inbox_take", { p_fiscal_number: number ?? null });
  if (error) throw busy();
  return data == null ? null : pending.parse(data);
}

// The existing mail path checks current SUF, order, Calculus and address again.
// Only claim_inbox_mail can atomically release a ticket for this generation and lease.
export async function processFiscalInbox(number?: string): Promise<boolean> {
  let job = await take(number);
  if (!job && number) {
    // A print usually arrives before the scheduled check has recorded BrojFiskala.
    await processFiscalChecks(3, Date.now() + 20_000);
    job = await take(number);
  }
  if (!job) return false;
  let retry = false;
  try {
    const input = {
      orderId: job.order_id, documentId: job.document_id, fiscalNumber: job.fiscal_number,
      pdfBase64: open(job).toString("base64"),
    };
    await sendFiscalMail(job.actor_id, input, undefined, { generation: job.generation, lease: job.lease });
    return true;
  } catch (error) {
    retry = error instanceof HttpError && (error.status >= 500 || error.status === 429);
  }
  // If the claim (or the reply to it) was lost, its consumed lease cannot be retried.
  const resolution = await db().rpc("fiscal_inbox_resolve", {
    p_generation: job.generation, p_lease: job.lease, p_result: retry ? "retry" : "review",
  });
  if (resolution.error) throw busy();
  return false;
}
