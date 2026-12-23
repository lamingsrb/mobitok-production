import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { prepareZXingModule, readBarcodes, ZXING_WASM_SHA256 } from "zxing-wasm/reader";
import { PDFiumLibrary, type PDFiumPage } from "@hyzyla/pdfium/inline";
import jsQR from "jsqr";
import { requestWithDeadline } from "../request-deadline";
import { HttpError } from "./supabase";

type Expected = { fiscalNumber: string; amount: number };
const sellerPib = "115987689";
const invalid = () => new HttpError(422, "Priložite originalni fiskalni PDF iz kase. Proverite sadržaj i broj strana.");
const mismatch = () => new HttpError(409, "Broj računa, PIB, vrsta prodaje ili iznos ne odgovara porudžbini. Proverite račun u kasi.");
const unavailable = () => new HttpError(503, "Provera računa u Poreskoj upravi trenutno nije dostupna. Račun nije poslat.");

const ambiguous = () => new HttpError(422, "PDF sadrži više QR kodova. Izaberite PDF samo jednog fiskalnog računa.");
const unreadable = () => new HttpError(422, "QR kod nije čitljiv. Račun nije poslat. Izaberite originalni PDF iz kase ili prilog iz mejla. Proverite da li se vidi ceo QR kod sa belom ivicom.");
const unsafeUrl = () => new HttpError(409, "QR kod nije link za proveru fiskalnog računa kod Poreske uprave. Proverite da li ste izabrali fiskalni račun umesto naloga za uplatu.");

// The host and scheme are case-insensitive. Some TaxCore configurations
// explicitly include the default TLS port. Never use a scanned origin for fetch.
const productionOrigin = /^https:\/\/suf\.purs\.gov\.rs(?::443)?(?=\/)/i;
const productionUrl = "https://suf.purs.gov.rs/v/?vl=";
function verifiedLink(qr: string) {
  if (!productionOrigin.test(qr) || /[\s\p{Cc}]/u.test(qr)) throw unsafeUrl();
  const path = qr.replace(productionOrigin, "");
  if (!path.startsWith("/v/?vl=")) throw new HttpError(409,
    "QR kod vodi na adresu Poreske uprave, ali putanja za proveru nije prepoznata. Proverite format računa u kasi.");
  const payload = path.slice("/v/?vl=".length);
  const badPayload = () => new HttpError(409,
    "Link Poreske uprave u QR kodu sadrži nepotpune ili nevažeće podatke. Izaberite originalni PDF iz kase.");
  if (!/^[A-Za-z0-9+/_=%-]{16,4096}$/.test(payload)) throw badPayload();
  let decoded: string;
  try { decoded = decodeURIComponent(payload); } catch { throw badPayload(); }
  if (!/^[A-Za-z0-9+/_-]{14,}={0,2}$/.test(decoded) || decoded.length < 16 || /[\s\p{Cc}]/u.test(decoded))
    throw badPayload();
  // Do not round-trip the signature through form decoding (literal plus is data).
  return productionUrl + payload;
}

// The reader package normally locates its WebAssembly on a CDN. Always inject
// the deployed bytes, before the first scan. A packaging error must not start a
// network download or be reported as a bad receipt.
const readerUnavailable = () => new HttpError(503, "Čitač fiskalnih računa trenutno nije dostupan. Račun nije poslat.");
let ready: Promise<void> | undefined;
async function initReader() {
  const path = join(process.cwd(), "node_modules/zxing-wasm/dist/reader/zxing_reader.wasm");
  const bytes = await readFile(path);
  if (createHash("sha256").update(bytes).digest("hex") !== ZXING_WASM_SHA256) throw readerUnavailable();
  await prepareZXingModule({
    overrides: { wasmBinary: new Uint8Array(bytes).buffer, locateFile: () => path },
    fireImmediately: true,
  });
}

type Region = { left: number; top: number; right: number; bottom: number };
type Hit = { data: string; region: Region };
function bounds(corners: { x: number; y: number }[], width: number, height: number) {
  const left = Math.max(0, Math.floor(Math.min(...corners.map(c => c.x))));
  const right = Math.min(width, Math.ceil(Math.max(...corners.map(c => c.x))));
  const top = Math.max(0, Math.floor(Math.min(...corners.map(c => c.y))));
  const bottom = Math.min(height, Math.ceil(Math.max(...corners.map(c => c.y))));
  if (!(right > left && bottom > top)) throw invalid();
  return { left, right, top, bottom };
}
function relative(box: Region, width: number, height: number): Region {
  return { left: box.left / width, right: box.right / width, top: box.top / height, bottom: box.bottom / height };
}

// ZXing reads only the rendered page. It tolerates rotation, faint thermal
// print and nonintegral bitmap scaling. Never inspect hidden image objects.
async function scanPrinted(pixels: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): Promise<Hit | null> {
  ready ??= initReader().catch(() => { ready = undefined; throw readerUnavailable(); });
  await ready;
  const symbols = await readBarcodes({ data: pixels, width, height, colorSpace: "srgb" }, {
    formats: ["QRCode"], maxNumberOfSymbols: 2, tryHarder: true, tryRotate: true, tryDownscale: true,
    tryInvert: false, returnErrors: false,
  }).catch(() => { throw readerUnavailable(); });
  if (symbols.length > 1) throw ambiguous();
  const code = symbols[0];
  if (!code) return null;
  if (!code.isValid || code.error || code.format !== "QRCode" || code.sequenceSize !== -1) throw invalid();
  const { topLeft, topRight, bottomLeft, bottomRight } = code.position;
  const box = bounds([topLeft, topRight, bottomLeft, bottomRight], width, height);
  // A SUF URL is ASCII. Preserve every raw byte rather than any reader display formatting.
  return { data: Buffer.from(code.bytes).toString("latin1"), region: relative(box, width, height) };
}

// Same URL in two different positions still means two codes. Conversely,
// independent reads of the same physical symbol must agree byte for byte.
function reconcile(a: Hit | null, b: Hit | null): Hit | null {
  if (!a || !b) return a ?? b;
  const x = a.region, y = b.region;
  const w = Math.min(x.right, y.right) - Math.max(x.left, y.left);
  const h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
  const area = (r: Region) => (r.right - r.left) * (r.bottom - r.top);
  if (a.data !== b.data || w <= 0 || h <= 0 || w * h < 0.5 * Math.max(area(x), area(y))) throw ambiguous();
  return a;
}

// jsQR returns one code per search. Mask its footprint and check the rest of the page too.
function singleQr(pixels: Uint8ClampedArray, width: number, height: number) {
  const first = jsQR(pixels, width, height, { inversionAttempts: "dontInvert" });
  if (!first) return null;
  const { topLeftCorner, topRightCorner, bottomLeftCorner, bottomRightCorner } = first.location;
  const box = bounds([topLeftCorner, topRightCorner, bottomLeftCorner, bottomRightCorner], width, height);
  const { left, right, top, bottom } = box;
  for (let y = top; y < bottom; y++) pixels.fill(255, (y * width + left) * 4, (y * width + right) * 4);
  if (jsQR(pixels, width, height, { inversionAttempts: "dontInvert" })) throw ambiguous();
  return { data: first.data, region: relative(box, width, height) };
}

// Separate ink at the white gutters of a printed receipt. Bands are disjoint,
// so two different codes, even with the same URL, cannot become one result.
function inkBands(counts: Uint16Array) {
  const ranges: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= counts.length; i++) {
    if (counts[i] >= 4) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      if (i - start >= 64) ranges.push([start, i]);
      start = -1;
    }
  }
  return ranges;
}

// Separate rows and columns, then tighten each region again. This handles
// mixed heights (including a smaller QR with a text header next to a large QR).
// Regions do not overlap, so each pass reads at most one page of pixels.
function inkBoxes(data: Uint8Array, width: number, height: number) {
  let boxes: Region[] = [{ left: 0, right: width, top: 0, bottom: height }];
  for (const rows of [true, false, true, false]) {
    const next: Region[] = [];
    for (const box of boxes) {
      const { left, right, top, bottom } = box;
      const counts = new Uint16Array(rows ? bottom - top : right - left);
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          if (data[y * width + x] < 185) counts[rows ? y - top : x - left]++;
        }
      }
      for (const [start, end] of inkBands(counts)) {
        next.push(rows ? { ...box, top: top + start, bottom: top + end }
          : { ...box, left: left + start, right: left + end });
      }
    }
    boxes = next;
  }
  return boxes;
}

// Fractional scaling of an A4 printout can give identical modules different
// widths. Infer the grid from the two alternating timing lines and sample the
// original ink at each cell's center. jsQR still decodes and validates the QR.
// No receipt fields, URL characters or expected data are used to fill gaps.
function sampleGrid(data: Uint8Array, width: number, box: Region) {
  const w = box.right - box.left, h = box.bottom - box.top;
  const sample = (x: number, y: number, n: number) =>
    data[(box.top + Math.floor((y + 0.5) * h / n)) * width + box.left + Math.floor((x + 0.5) * w / n)];
  let fit = 0.88, size = 0;
  for (let n = 21; n <= 177 && n * 1.5 <= Math.min(w, h); n += 4) {
    let score = 0;
    for (let i = 8; i < n - 8; i++) {
      const dark = i % 2 === 0;
      if ((sample(i, 6, n) < 145) === dark) score++;
      if ((sample(6, i, n) < 145) === dark) score++;
    }
    const ratio = score / (2 * (n - 16));
    if (ratio >= fit) { fit = ratio; size = n; }
  }
  if (!size) return null;
  // Four pixels per module with a four-module white border.
  const side = (size + 8) * 4;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const ink = sample(x, y, size);
      for (let dy = 0; dy < 4; dy++) {
        let j = (((y + 4) * 4 + dy) * side + (x + 4) * 4) * 4;
        for (let dx = 0; dx < 4; dx++, j += 4) pixels[j] = pixels[j + 1] = pixels[j + 2] = ink;
      }
    }
  }
  return jsQR(pixels, side, side, { inversionAttempts: "dontInvert" })?.data ?? null;
}

// A whole-page scan scales down very long rolls. Re-render visible content
// only (not hidden PDF image objects) in grayscale, using at most 9 MP per page.
// Mask any first-pass hit to catch a second, smaller code at this resolution.
async function detailedQr(page: PDFiumPage, w: number, h: number, previous: Hit | null) {
  const scale = Math.min(6, Math.sqrt(9_000_000 / (w * h)), 15000 / Math.max(w, h));
  const { width, height, data } = await page.render({
    scale, colorSpace: "Gray", transparent: false, renderFormFields: false,
  });
  // Recheck the entire page at the finer resolution. One small code may
  // be readable only here, even when a larger one decoded on the first pass.
  const rgba = new Uint8ClampedArray(data.length * 4).fill(255);
  for (let i = 0, j = 0; i < data.length; i++, j += 4) {
    rgba[j] = rgba[j + 1] = rgba[j + 2] = data[i];
  }
  const hit = reconcile(await scanPrinted(rgba, width, height), previous);
  if (hit) {
    const { region } = hit;
    const left = Math.floor(region.left * width), right = Math.ceil(region.right * width);
    for (let y = Math.floor(region.top * height); y < Math.ceil(region.bottom * height); y++)
      data.fill(255, y * width + left, y * width + right);
  }
  let value: string | null = hit?.data ?? null;
  let candidates = 0;
  for (const box of inkBoxes(data, width, height)) {
    const cw = box.right - box.left, ch = box.bottom - box.top;
    if (cw > 1.2 * ch || ch > 1.2 * cw) continue;
    if (++candidates > 16) throw invalid();
    const found = sampleGrid(data, width, box);
    if (found === null) continue;
    if (value !== null) throw ambiguous();
    value = found;
  }
  return value;
}

async function readQr(pdf: Buffer, expected?: Expected) {
  if (pdf.length > 2 * 1024 * 1024 || !pdf.subarray(0, 5).equals(Buffer.from("%PDF-")) ||
      !/%%EOF\s*$/.test(pdf.subarray(-128).toString("latin1")) ||
      /\/(?:JS|JavaScript|Launch|EmbeddedFile|RichMedia|XFA|AcroForm|SubmitForm|Encrypt)\b/.test(pdf.toString("latin1")))
    throw invalid();
  const library = await PDFiumLibrary.init({ disableBase64Warning: true });
  try {
    const doc = await library.loadDocument(pdf);
    try {
      const count = doc.getPageCount();
      if (count < 1 || count > 6) throw invalid();
      let qr: string | null = null;
      let text = "";
      for (const page of doc.pages()) {
        try {
          const { originalWidth: w, originalHeight: h } = page.getOriginalSize();
          if (![w, h].every(n => Number.isFinite(n) && n >= 40 && n <= 5000)) throw invalid();
          text += "\n" + page.getText();
          if (text.length > 100_000) throw invalid();
          const scale = Math.min(4, Math.sqrt(4_000_000 / (w * h)), 4200 / Math.max(w, h));
          const image = await page.render({ scale, colorSpace: "RGBA", transparent: false, renderFormFields: false });
          const pixels = new Uint8ClampedArray(image.data);
          const printed = await scanPrinted(pixels, image.width, image.height);
          const first = reconcile(printed, singleQr(pixels, image.width, image.height));
          const value = await detailedQr(page, w, h, first);
          if (value === null) continue;
          if (qr !== null) throw ambiguous();
          qr = value;
        } finally { page.close(); }
      }
      // Images and PDFs with missing text mappings are bound by the signed receipt's SUF result.
      const numbers = new Set(text.match(/\b[A-Z0-9]{8}-[A-Z0-9]{8}-[1-9]\d{0,9}\b/g) ?? []);
      if (numbers.size > 1 || (expected && numbers.size && !numbers.has(expected.fiscalNumber))) throw mismatch();
      if (qr === null) throw unreadable();
      return { qr: verifiedLink(qr), numbers };
    } finally { doc.destroy(); }
  } finally { library.destroy(); }
}

// Do not log the URL, PFR payload, provider response or PDF. Only the official
// verification URL encoded on the receipt leaves this process before sending.
async function verifyReceipt(url: string): Promise<Expected> {
  const result = await requestWithDeadline(async signal => {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      signal, cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
    });
    if (!res.ok || !res.headers.get("content-type")?.toLowerCase().startsWith("application/json") || !res.body)
      throw unavailable();
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 1_000_000) { await reader.cancel(); throw unavailable(); }
        chunks.push(chunk.value);
      }
    } finally { reader.releaseLock(); }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }, { timeoutMs: 8500 }).catch(() => { throw unavailable(); });
  const req = result?.invoiceRequest, invoice = result?.invoiceResult;
  const amount = invoice?.totalAmount, fiscalNumber = invoice?.invoiceNumber;
  if (result?.isValid !== true || result.refundStatus !== null || req?.taxId !== sellerPib ||
      req.invoiceType !== 0 || req.transactionType !== 0 ||
      typeof fiscalNumber !== "string" || !/^[A-Z0-9]{8}-[A-Z0-9]{8}-[1-9]\d{0,9}$/.test(fiscalNumber) ||
      typeof amount !== "number" || !(amount > 0) || !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(amount))) throw mismatch();
  return { fiscalNumber, amount };
}

async function inspect(pdf: Buffer, expected?: Expected): Promise<Expected> {
  const { qr, numbers } = await readQr(pdf, expected).catch(error => { throw error instanceof HttpError ? error : invalid(); });
  const verified = await verifyReceipt(qr);
  if ((numbers.size && !numbers.has(verified.fiscalNumber)) ||
    (expected && (verified.fiscalNumber !== expected.fiscalNumber || verified.amount !== expected.amount))) throw mismatch();
  return verified;
}

/** An incoming file has no trusted order metadata. Only the SUF verification identifies its receipt. */
export async function inspectIncomingFiscalPdf(pdf: Buffer): Promise<{ fiscalNumber: string; amount: number }> {
  return inspect(pdf);
}

export async function validateFiscalPdf(pdf: Buffer, expected: Expected) {
  if (!expected) throw mismatch();
  await inspect(pdf, expected);
}
