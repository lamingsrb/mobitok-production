import { PDFiumLibrary } from "@hyzyla/pdfium/inline";
import jsQR from "jsqr";
import { requestWithDeadline } from "../request-deadline";
import { HttpError } from "./supabase";

type Expected = { fiscalNumber: string; amount: number };
const sellerPib = "115987689";
const invalid = () => new HttpError(422, "Priložite originalni fiskalni PDF iz kase. Proverite sadržaj i broj strana.");
const mismatch = () => new HttpError(409, "Broj računa, PIB, vrsta prodaje ili iznos ne odgovara porudžbini. Proverite račun u kasi.");
const unavailable = () => new HttpError(503, "Provera računa u Poreskoj upravi trenutno nije dostupna. Račun nije poslat.");

async function readQr(pdf: Buffer, expected: Expected) {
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
      let qr = "";
      let text = "";
      for (const page of doc.pages()) {
        try {
          const { originalWidth: w, originalHeight: h } = page.getOriginalSize();
          if (![w, h].every(n => Number.isFinite(n) && n >= 40 && n <= 5000)) throw invalid();
          text += "\n" + page.getText();
          if (text.length > 100_000) throw invalid();
          const scale = Math.min(4, Math.sqrt(4_000_000 / (w * h)), 4200 / Math.max(w, h));
          const image = await page.render({ scale, colorSpace: "RGBA", transparent: false, renderFormFields: false });
          const value = jsQR(new Uint8ClampedArray(image.data), image.width, image.height, { inversionAttempts: "dontInvert" });
          if (!value) continue;
          if (qr) throw invalid();
          qr = value.data;
        } finally { page.close(); }
      }
      // Images and PDFs with missing text mappings are bound by the signed receipt's SUF result.
      const numbers = text.match(/\b[A-Z0-9]{8}-[A-Z0-9]{8}-[1-9]\d{0,9}\b/g) ?? [];
      if (numbers.some(number => number !== expected.fiscalNumber)) throw mismatch();
      if (!qr) throw new HttpError(422, "QR kod na PDF-u se ne čita. Proverite štampu iz kase i sačuvajte ispravan PDF.");
      // Only the official production verification endpoint. Never follow arbitrary PDF URLs.
      if (!/^https:\/\/suf\.purs\.gov\.rs\/v\/\?vl=[A-Za-z0-9+/_=%-]{16,4096}$/.test(qr) ||
          /%(?![0-9a-f]{2})/i.test(qr) || /[\s\p{Cc}]/u.test(qr)) throw mismatch();
      return qr;
    } finally { doc.destroy(); }
  } finally { library.destroy(); }
}

// Do not log the URL, PFR payload, provider response or PDF. Only the official
// verification URL encoded on the receipt leaves this process before sending.
async function verifyReceipt(url: string, expected: Expected) {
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
  const total = invoice?.totalAmount;
  if (result?.isValid !== true || result.refundStatus !== null || req?.taxId !== sellerPib ||
      req.invoiceType !== 0 || req.transactionType !== 0 || invoice?.invoiceNumber !== expected.fiscalNumber ||
      typeof total !== "number" || total !== expected.amount || !(expected.amount > 0)) throw mismatch();
}

export async function validateFiscalPdf(pdf: Buffer, expected: Expected) {
  const url = await readQr(pdf, expected).catch(error => { throw error instanceof HttpError ? error : invalid(); });
  await verifyReceipt(url, expected);
}
