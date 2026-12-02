import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { requestWithDeadline } from "../request-deadline";
import { detectSiteImageMime, isSiteMediaName, SITE_MEDIA_BUCKET, SITE_MEDIA_MAX_UPLOAD_BYTES, type SiteMediaUpload, type SiteMediaUsage } from "../site-content";
import { siteContentRpc } from "./site-content";
import { getAdminClient, HttpError } from "./supabase";

const MIME_FORMAT = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp" } as const;
const MAX_DIMENSION = 1920;
const MAX_PIXELS = 16_000_000;
const TOO_LARGE = "Slika je veća od 300 KB. Smanjite je i pokušajte ponovo.";

async function readSiteImage(request: Request): Promise<Buffer> {
  if (Number(request.headers.get("content-length")) > SITE_MEDIA_MAX_UPLOAD_BYTES) throw new HttpError(413, TOO_LARGE);
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "Izaberite sliku za otpremanje.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      if (signal.aborted) throw new HttpError(408, "Otpremanje je prekinuto. Pokušajte ponovo.");
      const chunk = await reader.read();
      if (signal.aborted) throw new HttpError(408, "Otpremanje je prekinuto. Pokušajte ponovo.");
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > SITE_MEDIA_MAX_UPLOAD_BYTES) throw new HttpError(413, TOO_LARGE);
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function normalizeSiteImage(bytes: Uint8Array, contentType: string): Promise<Buffer> {
  if (bytes.byteLength > SITE_MEDIA_MAX_UPLOAD_BYTES) throw new HttpError(413, TOO_LARGE);
  const mime = detectSiteImageMime(bytes);
  if (!mime || mime !== contentType) throw new HttpError(415, "Izaberite ispravnu JPEG, PNG ili WebP sliku.");

  const sharp = (await import("sharp")).default;
  const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "error", sequentialRead: true });
  try {
    const meta = await image.metadata();
    if (meta.format !== MIME_FORMAT[mime] || (meta.pages ?? 1) > 1) throw new Error("Invalid raster");
    const encode = (dimension: number, quality: number) => image.clone().rotate()
      .resize({ width: dimension, height: dimension, fit: "inside", withoutEnlargement: true })
      .webp({ quality, effort: 3 }).timeout({ seconds: 4 }).toBuffer();
    let output = await encode(MAX_DIMENSION, 82);
    if (output.byteLength > SITE_MEDIA_MAX_UPLOAD_BYTES) output = await encode(MAX_DIMENSION, 64);
    if (output.byteLength > SITE_MEDIA_MAX_UPLOAD_BYTES) output = await encode(1440, 58);
    if (output.byteLength > SITE_MEDIA_MAX_UPLOAD_BYTES) throw new HttpError(413, TOO_LARGE);
    return output;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(415, "Slika nije čitljiva ili je animirana. Izaberite ispravnu JPEG, PNG ili WebP sliku.");
  }
}

export async function uploadSiteImage(actorId: string, request: Request): Promise<SiteMediaUpload> {
  const contentType = request.headers.get("content-type")?.toLowerCase().split(";", 1)[0].trim();
  if (contentType !== "image/jpeg" && contentType !== "image/png" && contentType !== "image/webp") {
    throw new HttpError(415, "Izaberite JPEG, PNG ili WebP sliku.");
  }

  const image = await normalizeSiteImage(await readSiteImage(request), contentType);
  const name = `${randomUUID()}.webp`;
  const args = { p_actor: actorId, p_name: name };
  await siteContentRpc("reserve_site_media", { ...args, p_bytes: image.byteLength }, request.signal);
  const { error } = await requestWithDeadline(
    (signal) => getAdminClient(signal).storage.from(SITE_MEDIA_BUCKET).upload(name, image, {
      contentType: "image/webp", cacheControl: "31536000", upsert: false,
    }),
    { timeoutMs: 10_000, signal: request.signal },
  ).catch(() => { throw new HttpError(503, "Slika nije otpremljena. Pokušajte ponovo."); });
  if (error) throw new HttpError(503, "Slika nije otpremljena. Pokušajte ponovo.");

  // If the request stops after storage accepted bytes, cleanup can find the reservation.
  const storage = await siteContentRpc<SiteMediaUsage>("complete_site_media", args, request.signal);
  return { name, storage };
}

export function authorizedSiteMediaCleanup(header: string | null, secret = process.env.SUPPLIER_SYNC_TOKEN) {
  if (!secret || secret.length < 16 || !header || !/^Bearer [a-f0-9]{64}$/.test(header)) return false;
  const expected = createHmac("sha256", secret).update("mobitok:site-media-cleanup:v1").digest("hex");
  return timingSafeEqual(Buffer.from(header.slice(7)), Buffer.from(expected));
}

export async function cleanSiteMedia(signal: AbortSignal) {
  const names = await siteContentRpc<string[]>("claim_site_media_cleanup", {}, signal);
  if (!Array.isArray(names) || !names.every(isSiteMediaName)) throw new HttpError(503, "Čišćenje slika trenutno nije dostupno.");
  if (!names.length) return { collected: 0 };

  const { error } = await requestWithDeadline(
    (cleanupSignal) => getAdminClient(cleanupSignal).storage.from(SITE_MEDIA_BUCKET).remove(names),
    { timeoutMs: 10_000, signal },
  ).catch(() => { throw new HttpError(503, "Čišćenje slika trenutno nije dostupno."); });
  if (error) throw new HttpError(503, "Čišćenje slika trenutno nije dostupno.");
  const collected = await siteContentRpc<number>("complete_site_media_cleanup", { p_names: names }, signal);
  return { collected };
}
