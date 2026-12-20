import { getAdminClient, HttpError } from "./supabase";
import { loadCalculusDraftConfig, readCalculusDocument } from "./calculus";
import type { inspectCalculusOrder } from "./calculus-transfer";
import { saveOtpObservation } from "./otp-observation";

type Candidate = { order_id: string; document_id: string; reference: string };
type FiscalEvidence = {
  exists: boolean;
  referenceMatches: boolean;
  fiscalKnown: boolean;
  fiscalNumber: string | null;
  documentNumber: string | null;
};

async function storeFiscalCheck(
  orderId: string, documentId: string, number: string | null, documentNumber: string | null, error: string | null, allowMissing = false,
) {
  const { data, error: dbError } = await getAdminClient(AbortSignal.timeout(4000)).rpc("record_calculus_fiscal_check", {
    p_order_id: orderId, p_document_id: documentId, p_number: number, p_document_number: documentNumber, p_error: error,
  });
  if (allowMissing && dbError?.message === "NOT_FOUND") return null;
  if (dbError?.message === "FISCAL_EVIDENCE_CHANGED") throw new HttpError(409, "Potvrđeni fiskalni broj se razlikuje. Proverite račun u Calculusu sa knjigovođom.");
  if (dbError?.message === "CALCULUS_DOCUMENT_CHANGED") throw new HttpError(409, "Dokument porudžbine je promenjen. Ponovo proverite fakturu.");
  if (dbError) throw new HttpError(503, "Evidencija fiskalizacije trenutno nije dostupna.");
  return data;
}

function fiscalValues(evidence: FiscalEvidence) {
  if (!evidence.exists) return { number: null, documentNumber: null, error: "Dokument više nije pronađen u Calculusu." };
  if (!evidence.referenceMatches) return { number: null, documentNumber: null, error: "Referenca dokumenta ne odgovara porudžbini." };
  if (!evidence.fiscalKnown) return { number: null, documentNumber: evidence.documentNumber, error: "Calculus nije potvrdio polje fiskalnog računa." };
  const number = evidence.fiscalNumber;
  if (number && (number.length < 5 || number.length > 60 || /[\p{Cc}]/u.test(number)))
    return { number: null, documentNumber: evidence.documentNumber, error: "Fiskalni broj iz Calculusa zahteva proveru." };
  return { number, documentNumber: evidence.documentNumber, error: null };
}

export async function recordInspectedFiscalEvidence(orderId: string, result: Awaited<ReturnType<typeof inspectCalculusOrder>>) {
  if (!result.document_id) return null;
  const measured = fiscalValues({ ...result.inspection, documentNumber: result.document_number });
  const row = await storeFiscalCheck(orderId, result.document_id, measured.number, measured.documentNumber, measured.error, true);
  if (row?.packed_at && row.otp_state === "not_sent" && result.inspection.otpObservation) {
    await saveOtpObservation(orderId, result.document_id, row.otp_checked_at ?? null, result.inspection.otpObservation).catch(() => false);
  }
  return row;
}

/** Polls only the already exported order documents selected by the DB. */
export async function processFiscalChecks(limit: number, deadline: number) {
  const { data, error } = await getAdminClient(AbortSignal.timeout(4000)).rpc("calculus_fiscal_candidates", { p_limit: limit });
  if (error || !Array.isArray(data)) return { checked: 0, observed: 0 };
  if (!data.length) return { checked: 0, observed: 0 };
  let config: ReturnType<typeof loadCalculusDraftConfig>;
  try { config = loadCalculusDraftConfig(); }
  catch { return { checked: 0, observed: 0 }; }
  let checked = 0, observed = 0;
  for (const candidate of data as Candidate[]) {
    if (deadline - Date.now() < 5000) break;
    let values: ReturnType<typeof fiscalValues>;
    try {
      const document = await readCalculusDocument(config, candidate.document_id, Math.min(deadline - 3000, Date.now() + 15_000));
      values = fiscalValues({
        exists: Boolean(document), referenceMatches: document?.reference === candidate.reference,
        fiscalKnown: Boolean(document?.fiscalKnown), fiscalNumber: document?.fiscalNumber ?? null,
        documentNumber: document?.number || null,
      });
    } catch {
      values = { number: null, documentNumber: null, error: "Calculus trenutno nije potvrdio stanje dokumenta." };
    }
    try {
      await storeFiscalCheck(candidate.order_id, candidate.document_id, values.number, values.documentNumber, values.error);
      checked += 1;
      if (values.number) observed += 1;
    } catch {
      // Another admin may have updated the order or the export while reading.
      // Keep other candidates moving; no fabricated evidence.
    }
  }
  return { checked, observed };
}
