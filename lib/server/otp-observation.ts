import { loadCalculusDraftConfig, readCalculusDocument, readCalculusLinkedDocuments } from "./calculus";
import { getAdminClient } from "./supabase";

type Candidate = { order_id: string; document_id: string; reference: string; otp_checked_at: string | null };
type Observation = { status: "absent" | "review" } | { status: "linked"; id: string; number: string };

// A link is useful to prevent duplicate entry. It never attests to quantities or posting.
export function observeOtp(faId: string, links: Awaited<ReturnType<typeof readCalculusLinkedDocuments>> | null): Observation {
  if (links?.length === 0) return { status: "absent" };
  const link = links?.[0];
  if (links?.length !== 1 || !link || link.type !== "MIEOTPREM" || link.id === faId ||
      !/^[1-9]\d{0,9}$/.test(link.id) || !link.number.trim() || link.number.length > 60 || /[\p{Cc}]/u.test(link.number))
    return { status: "review" };
  return { status: "linked", id: link.id, number: link.number.trim() };
}

export async function saveOtpObservation(orderId: string, faId: string, expectedAt: string | null, observation: Observation) {
  const { data, error } = await getAdminClient(AbortSignal.timeout(3000)).rpc("record_calculus_otp_observation", {
    p_order_id: orderId, p_fa_id: faId, p_expected_at: expectedAt, p_status: observation.status,
    p_otp_id: observation.status === "linked" ? observation.id : null,
    p_otp_number: observation.status === "linked" ? observation.number : null,
  });
  return !error && data === true;
}

export async function processOtpObservations(limit: number, deadline: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 5 || deadline - Date.now() < 7000) return 0;
  const { data, error } = await getAdminClient(AbortSignal.timeout(3000)).rpc("calculus_otp_candidates", { p_limit: limit });
  if (error || !Array.isArray(data) || !data.length) return 0;
  const config = loadCalculusDraftConfig();
  let checked = 0;
  for (const candidate of data.slice(0, limit) as Candidate[]) {
    if (deadline - Date.now() < 6000) break;
    const { order_id, document_id, reference, otp_checked_at } = candidate;
    const end = Math.min(deadline - 3000, Date.now() + 10_000);
    let observation: Observation = { status: "review" };
    try {
      const fa = await readCalculusDocument(config, document_id, end);
      if (fa && reference && fa.reference === reference && Object.values(config.settings.documentTypes).includes(fa.prefix)) {
        observation = observeOtp(fa.id, await readCalculusLinkedDocuments(config, fa.id, end));
      }
    } catch {
      // Failed/ambiguous reads must not be interpreted as an absent document.
    }
    if (await saveOtpObservation(order_id, document_id, otp_checked_at, observation).catch(() => false)) checked++;
  }
  return checked;
}
