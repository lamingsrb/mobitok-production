import { z } from "zod";
import {
  CALCULUS_MANUAL_MAPPINGS_SINCE,
  calculusCodeUsable,
  calculusDraftRemovable,
  calculusExportRow,
  deleteCalculusDocument,
  loadCalculusDraftConfig,
  prepareCalculusDraft,
  readCalculusDocument,
  readCalculusLinkedDocuments,
  resolveCalculusDraft,
  visibleCalculusExport,
  writeCalculusDraft,
  type CalculusConfig,
} from "./calculus";
import { getAdminClient, HttpError } from "./supabase";
import { resolveRetailBuyer, type BuyerStatus } from "./calculus-customer";
import { addOrderedArticle } from "./calculus-article-import";
import { observeOtp } from "./otp-observation";

const claimSchema = calculusExportRow.extend({ claimed: z.boolean() });
const stateFields = "state,document_id,document_number,buyer_status,updated_at";
const unavailable = "Evidencija prenosa u Calculus trenutno nije dostupna.";
const ineligible = "Za prenos u Calculus porudžbina mora biti primljena ili u obradi. Proverite da li se plaća pouzećem, ima važeću rezervaciju na kartici ili potvrđenu uplatu.";
const adminRequired = "Potreban je administratorski pristup.";
type ExportRow = z.infer<typeof calculusExportRow>;
const orderFields =
  "reference,status,updated_at,demo,currency,payment_method,payment_status,customer,total,discount_percent,delivery_fee_snapshot,payable_total,order_items(product_id,name,quantity,unit_price,line_total,supplier_sku)";

export function calculusTransferReady() {
  if (process.env.CALCULUS_DRAFT_EXPORT_ENABLED !== "true") return false;
  try {
    loadCalculusDraftConfig();
    return true;
  } catch {
    return false;
  }
}

// The locked claim in PostgreSQL also verifies the matching bank event and its dispatch deadline.
export function calculusOrderEligible(order: {
  demo?: boolean | null; currency?: string | null; status?: string | null;
  payment_method?: string | null; payment_status?: string | null;
}) {
  return order.demo === false && order.currency === "RSD" && (order.status === "received" || order.status === "reviewing") && (
    (order.payment_method === "cod" && order.payment_status === "unpaid") ||
    (order.payment_method === "card" && order.payment_status === "authorized") ||
    ((order.payment_method === "card" || order.payment_method === "ips_qr") && order.payment_status === "paid")
  );
}

async function readExport(orderId: string) {
  const { data, error } = await getAdminClient(AbortSignal.timeout(4000))
    .from("calculus_order_exports").select(`${stateFields},actor_id`).eq("order_id", orderId).maybeSingle();
  if (error) throw new HttpError(503, unavailable);
  return data ? { ...calculusExportRow.parse(data), actor_id: String(data.actor_id) } : null;
}

async function readOrderIdentity(orderId: string) {
  const { data, error } = await getAdminClient(AbortSignal.timeout(4000))
    .from("orders").select("reference,status").eq("id", orderId).maybeSingle();
  if (error) throw new HttpError(503, "Porudžbina trenutno nije dostupna.");
  if (!data) throw new HttpError(404, "Porudžbina ne postoji.");
  return data as { reference: string; status: string };
}

export async function inspectCalculusOrder(orderId: string, config = loadCalculusDraftConfig(), persist = true) {
  const current = await readExport(orderId);
  if (!current?.document_id) throw new HttpError(409, "Prenos još nema potvrđen ID dokumenta.");
  const order = await readOrderIdentity(orderId);
  const deadline = Date.now() + 45_000;
  const document = await readCalculusDocument(config, current.document_id, deadline);
  const referenceMatches = Boolean(document && document.reference === order.reference);
  // Read-only inspection also works for a protected or manually processed invoice.
  const linked = document && referenceMatches
    ? await readCalculusLinkedDocuments(config, current.document_id, deadline).catch(() => null)
    : null;
  const number = referenceMatches && document?.number ? document.number : current.document_number ?? null;
  let result = visibleCalculusExport(current);
  if (persist && number !== current.document_number && current.state !== "sending") {
    const { data, error } = await getAdminClient(AbortSignal.timeout(4000)).from("calculus_order_exports")
      .update({ document_number: number, updated_at: new Date().toISOString() })
      .eq("order_id", orderId).eq("document_id", current.document_id).eq("state", current.state)
      .eq("updated_at", current.updated_at).select(stateFields).maybeSingle();
    if (error || !data) throw new HttpError(409, "Evidencija prenosa je promenjena. Ponovo proverite dokument.");
    result = visibleCalculusExport(calculusExportRow.parse(data));
  }
  return {
    ...result,
    document_number: number,
    inspection: {
      exists: Boolean(document),
      referenceMatches,
      fiscalNumber: referenceMatches ? document?.fiscalNumber ?? null : null,
      fiscalKnown: referenceMatches && Boolean(document?.fiscalKnown),
      linkedCount: linked?.length ?? null,
      ...(referenceMatches && document && Object.values(config.settings.documentTypes).includes(document.prefix)
        ? { otpObservation: observeOtp(document.id, linked) } : {}),
      removable: Boolean(document && referenceMatches && linked?.length === 0 &&
        current.state !== "sending" && calculusDraftRemovable(document, config.settings)),
      checkedAt: new Date().toISOString(),
    },
  };
}

async function saveExport(orderId: string, state: ExportRow["state"], documentId: string | null, documentNumber?: string | null, buyer?: BuyerStatus) {
  const { data, error } = await getAdminClient(AbortSignal.timeout(3000))
    .from("calculus_order_exports")
    .update({
      state, document_id: documentId, updated_at: new Date().toISOString(),
      ...(buyer ? { buyer_status: buyer } : {}),
      ...(documentNumber === undefined ? {} : { document_number: documentNumber }),
    })
    .eq("order_id", orderId).eq("state", "sending").select(stateFields).single();
  if (error || !data) throw new HttpError(503, unavailable);
  return calculusExportRow.parse(data);
}

export async function transferCalculusOrder(orderId: string, actorId: string, config = loadCalculusDraftConfig()) {
  const previous = await readExport(orderId);
  if (previous) return visibleCalculusExport(previous);

  const db = getAdminClient(AbortSignal.timeout(5000));
  const { data: order, error: orderError } = await db.from("orders").select(orderFields).eq("id", orderId).maybeSingle();
  if (orderError) throw new HttpError(503, "Porudžbina trenutno nije dostupna.");
  if (!order) throw new HttpError(404, "Porudžbina ne postoji.");
  if (!calculusOrderEligible(order)) throw new HttpError(409, ineligible);

  // A confirmed manual mapping wins; otherwise the code is the supplier code that the
  // article export wrote into the Calculus catalog (calculus-articles.ts).
  const codes: Record<string, { code: string; tax?: string | null }> = {};
  for (const item of order.order_items) {
    if (calculusCodeUsable(item.supplier_sku))
      Object.defineProperty(codes, item.product_id, { value: { code: item.supplier_sku }, enumerable: true, configurable: true });
  }
  const productIds = order.order_items.map((item) => item.product_id);
  if (productIds.length) {
    const { data: mappings, error } = await getAdminClient(AbortSignal.timeout(4000))
      .from("calculus_article_mappings").select("product_id,article_code,tax_code").in("product_id", productIds)
      .gte("updated_at", CALCULUS_MANUAL_MAPPINGS_SINCE);
    if (error) throw new HttpError(503, "Šifre artikala za Calculus trenutno nisu dostupne.");
    // Define own keys even when a legacy product ID is a JavaScript property name.
    for (const row of mappings ?? []) {
      Object.defineProperty(codes, row.product_id, {
        value: { code: row.article_code, tax: row.tax_code }, enumerable: true, configurable: true,
      });
    }
  }
  const prepared = prepareCalculusDraft(order, config.settings, codes);
  const resolveBy = Date.now() + 45_000;
  const draft = await resolveCalculusDraft(config, prepared, resolveBy, async (code) => {
    // Only the shop's own supplier code. A manually confirmed Calculus code must already exist.
    const item = order.order_items.find((line) => line.supplier_sku === code && codes[line.product_id]?.code === code
      && codes[line.product_id].tax === undefined);
    return item ? addOrderedArticle(config, item.product_id, code, resolveBy) : null;
  });
  const { data, error } = await getAdminClient(AbortSignal.timeout(4000))
    .rpc("claim_calculus_order_snapshot", { p_order_id: orderId, p_actor_id: actorId, p_updated_at: order.updated_at });
  if (error?.message === "CALCULUS_ORDER_CHANGED") throw new HttpError(409, "Porudžbina je promenjena. Osvežite je i ponovite prenos.");
  if (error?.message === "CALCULUS_ORDER_NOT_FOUND") throw new HttpError(404, "Porudžbina ne postoji.");
  if (error?.message === "CALCULUS_ORDER_INELIGIBLE") throw new HttpError(409, ineligible);
  if (error?.message === "CALCULUS_ADMIN_REQUIRED") throw new HttpError(403, adminRequired);
  if (error) throw new HttpError(503, unavailable);
  const claim = claimSchema.parse(data);
  if (!claim.claimed) return visibleCalculusExport(claim);

  let documentId: string | null = null;
  let buyer: BuyerStatus | undefined;
  try {
    if (!order.customer?.billingCompany) {
      // Registration is part of the existing, claimed invoice workflow only.
      // On a conflict retain the shared draft, never edit the shared contact.
      const contact = await resolveRetailBuyer(config, orderId, order.customer);
      buyer = contact.status;
      if (contact.id) draft.header.komitentID = contact.id;
    }
    const written = await writeCalculusDraft(config, draft, async (id) => {
      documentId = id;
      await saveExport(orderId, "sending", id, undefined, buyer);
    });
    return visibleCalculusExport(await saveExport(orderId, "exported", written.documentId, written.documentNumber, buyer));
  } catch {
    const review = await saveExport(orderId, "review_required", documentId, undefined, buyer).catch(() => null);
    if (review) return visibleCalculusExport(review);
    const recorded = await readExport(orderId).catch(() => null);
    if (recorded?.state === "exported") return visibleCalculusExport(recorded);
    return { state: "review_required" as const, document_id: documentId, document_number: null, updated_at: new Date().toISOString() };
  }
}

// Removes the shop's own draft from Calculus (cancelled order, or before an order edit)
// and frees the order for a new transfer. Require the current invoice identity,
// fiscal evidence and links before issuing a delete.
export async function removeCalculusDocument(
  orderId: string, actorId: string, reason: "cancelled" | "manual", config = loadCalculusDraftConfig(),
) {
  const current = await readExport(orderId);
  if (!current) return { removed: false, document_number: null };
  if (current.state === "sending" && Date.now() - Date.parse(current.updated_at) < 120_000)
    throw new HttpError(409, "Prenos u Calculus je upravo u toku. Pokušajte ponovo za minut.");
  if (!current.document_id)
    throw new HttpError(409, "Prenos nema sačuvan ID dokumenta. Pronađite nacrt u Calculusu po referenci porudžbine i obrišite ga ručno.");
  const { data: fulfillment, error: fulfillmentError } = await getAdminClient(AbortSignal.timeout(4000))
    .from("order_fulfillments").select("fiscal_number").eq("order_id", orderId).maybeSingle();
  if (fulfillmentError) throw new HttpError(503, "Evidencija fiskalizacije nije dostupna. Brisanje nije dozvoljeno.");
  if (fulfillment?.fiscal_number)
    throw new HttpError(409, "Dokument ima potvrđen fiskalni račun. Stornirajte ga u Calculusu po uputstvu knjigovođe.");
  const order = await readOrderIdentity(orderId);
  if (reason === "cancelled" && order.status !== "cancelled") throw new HttpError(409, "Porudžbina nije otkazana.");

  const deadline = Date.now() + 45_000;
  const document = await readCalculusDocument(config, current.document_id, deadline);
  const number = document?.number || current.document_number || current.document_id;
  if (document) {
    if (document.reference !== order.reference)
      throw new HttpError(409, "Referenca dokumenta u Calculusu ne odgovara porudžbini. Proverite dokument u Calculusu.");
    if (document.fiscalNumber)
      throw new HttpError(409, `Dokument ${number} ima fiskalni račun. Stornirajte ga u Calculusu po uputstvu knjigovođe.`);
    if (!calculusDraftRemovable(document, config.settings))
      throw new HttpError(409, `Dokument ${number} nije potvrđen kao nefiskalizovan i neproknjižen nacrt prodavnice. Proverite ga u Calculusu.`);
    const linked = await readCalculusLinkedDocuments(config, current.document_id, deadline);
    if (linked.length) {
      const numbers = linked.slice(0, 3).map((item) => item.number || item.id).join(", ");
      throw new HttpError(409, `Dokument ${number} ima vezane dokumente (${numbers}). Stornirajte ga u Calculusu po uputstvu knjigovođe.`);
    }
    // A staff member may work in Calculus during the linked-document read.
    const latest = await readCalculusDocument(config, current.document_id, deadline);
    if (!latest || latest.reference !== order.reference || !calculusDraftRemovable(latest, config.settings))
      throw new HttpError(409, `Stanje dokumenta ${number} se promenilo. Proverite ga u Calculusu.`);
    await deleteCalculusDocument(config, current.document_id, deadline);
    if (await readCalculusDocument(config, current.document_id, deadline))
      throw new HttpError(502, `Calculus nije potvrdio brisanje dokumenta ${number}. Proverite ga u Calculusu.`);
  }
  const { error } = await getAdminClient(AbortSignal.timeout(4000)).rpc("release_calculus_order_export", {
    p_actor_id: actorId, p_order_id: orderId, p_document_id: current.document_id, p_reason: reason,
  });
  if (error?.message === "CALCULUS_ADMIN_REQUIRED") throw new HttpError(403, adminRequired);
  if (error) throw new HttpError(503, unavailable);
  return { removed: true, document_number: number };
}

// Cancelled orders whose draft is still in Calculus. A document that cannot be removed
// is marked for review so staff see it and the job does not retry it every run.
export async function removeCancelledCalculusDocuments(limit: number, config = loadCalculusDraftConfig()) {
  const { data, error } = await getAdminClient(AbortSignal.timeout(4000))
    .from("calculus_order_exports")
    .select("order_id,actor_id,document_id,orders!inner(status)")
    .eq("state", "exported").eq("orders.status", "cancelled").not("document_id", "is", null)
    .order("updated_at").limit(limit);
  if (error) throw new HttpError(503, unavailable);
  let removed = 0;
  for (const row of data ?? []) {
    try {
      if ((await removeCalculusDocument(row.order_id, row.actor_id, "cancelled", config)).removed) removed += 1;
    } catch (failure) {
      if (failure instanceof HttpError && failure.status === 409) {
        await getAdminClient(AbortSignal.timeout(3000)).from("calculus_order_exports")
          .update({ state: "review_required", updated_at: new Date().toISOString() })
          .eq("order_id", row.order_id).eq("state", "exported");
      }
    }
  }
  return removed;
}

const queuedOrder = z.object({
  order_id: z.uuid(), actor_id: z.uuid(), lease_token: z.uuid(), attempt_count: z.number().int().positive(),
});

export async function processCalculusQueue(limit: number, deadline = Number.POSITIVE_INFINITY) {
  const config = loadCalculusDraftConfig();
  let processed = 0;
  while (processed < limit && deadline - Date.now() >= 140_000) {
    const { data, error } = await getAdminClient(AbortSignal.timeout(4000)).rpc("lease_calculus_transfer");
    if (error) throw new HttpError(503, unavailable);
    if (!data) break;
    const job = queuedOrder.parse(data);
    let state = "completed";
    let issue: string | null = null;
    let delay: number | null = null;
    try {
      const result = await transferCalculusOrder(job.order_id, job.actor_id, config);
      if (result.state === "sending") {
        state = "pending";
        delay = 120;
      }
    } catch (error) {
      if (error instanceof HttpError && (error.status === 404 || error.message === ineligible)) {
        state = "skipped";
      } else if (error instanceof HttpError && (error.status === 403 || error.status === 409)) {
        state = "blocked";
        issue = error.message.slice(0, 240);
      } else {
        issue = "Privremeni problem sa vezom prema Calculusu.";
        state = job.attempt_count >= 3 ? "blocked" : "pending";
        if (state === "pending") delay = 120 * job.attempt_count;
      }
    }
    const { error: finishError } = await getAdminClient(AbortSignal.timeout(4000))
      .rpc("finish_calculus_transfer", {
        p_order_id: job.order_id, p_lease_token: job.lease_token, p_state: state,
        p_error: issue, p_retry_seconds: delay,
      });
    if (finishError) throw new HttpError(503, unavailable);
    processed += 1;
  }
  return processed;
}

export type { CalculusConfig };
