import { z } from "zod";
import { getAdminClient, HttpError } from "./supabase";
import { SUPPLIER_CATALOGS } from "../supplier-source-types";
import { procurementError } from "./procurement";

const supplier = z.enum(SUPPLIER_CATALOGS.map(({ id }) => id) as [string, ...string[]]);
const identifier = z.uuid();
const version = z.number().int().positive();
const shortText = z.string().trim().max(60).default("");
const date = z.iso.date().nullable().optional();
const cost = z.number().min(0).max(9999999999.99).nullable();
const reason = z.string().trim().max(300).default("");
const receiptFields = {
  invoiceNumber: shortText,
  invoiceDate: date,
  orderReference: z.string().trim().max(160).default(""),
  note: z.string().trim().max(2000).default(""),
};
const receiptItem = z.object({
  orderItemId: identifier, groupVersion: version, quantity: z.number().int().positive(),
  unitCostNet: cost, costOverrideReason: reason,
});
export const fulfillmentActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ordered"), supplier, groups: z.array(z.object({ id: identifier, version })).min(1).max(200), reference: z.string().trim().max(160).optional() }),
  z.object({ action: z.literal("receipt"), requestId: identifier, supplier, ...receiptFields, items: z.array(receiptItem).min(1).max(500) }),
  z.object({ action: z.literal("edit_receipt"), receiptId: identifier, version, ...receiptFields, items: z.array(receiptItem.omit({ groupVersion: true, quantity: true })).max(500).default([]) }),
  z.object({ action: z.literal("stage"), orderId: identifier, version, stage: z.enum(["packed", "shipped", "delivered"]) }),
  z.object({
    action: z.literal("shipment"), orderId: identifier, version,
    provider: z.string().trim().min(1).max(60).refine(value => !/[\p{Cc}]/u.test(value), "Unesite naziv kurirske službe."),
    shipmentNumber: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9./_-]{2,59}$/, "Unesite važeći broj pošiljke.").transform(value => value.toUpperCase()),
    weightGrams: z.number().int().min(1).max(1000000).nullable(),
  }),
  z.object({ action: z.literal("shipment_return"), orderId: identifier, version, note: z.string().trim().min(3).max(500).refine(value => !/[\p{Cc}]/u.test(value), "Upišite razlog povrata u jednom redu.") }),
  z.object({ action: z.literal("manual"), kind: z.enum(["ukm", "otp"]), targetId: identifier, note: z.string().trim().min(3).max(2000) }),
  z.object({ action: z.literal("retry"), kind: z.enum(["ukm", "otp"]), targetId: identifier }),
  z.object({ action: z.literal("fiscal_tracking"), enabled: z.boolean() }),
]);
type Action = z.infer<typeof fulfillmentActionSchema>;
type AdminClient = ReturnType<typeof getAdminClient>;

const failureMessages: Record<string, [number, string]> = {
  CARD_DISPATCH_WINDOW: [409, "Termin predaje je van roka rezervacije na kartici. Izaberite raniji termin ili proverite rezervaciju sa bankom."],
  INVALID_SHIPMENT: [400, "Proverite naziv kurirske službe, broj pošiljke i masu."],
  SHIPMENT_NOT_READY: [409, "Najpre evidentirajte prijem, pakovanje, fiskalni račun i potrebno plaćanje."],
  SHIPMENT_LOCKED: [409, "Podaci o pošiljci su zaključani nakon predaje kuriru. Proverite istoriju i javite se administratoru."],
  SHIPMENT_DUPLICATE: [409, "Ovaj broj pošiljke već je povezan sa drugom porudžbinom. Proverite broj kod kurira."],
  INVALID_SHIPMENT_RETURN: [400, "Upišite razlog povrata kurira (3–500 znakova)."],
  SHIPMENT_RETURN_NOT_READY: [409, "Povrat kurira može se evidentirati za pošiljku koja je predata kuriru i još nije isporučena."],
  IDEMPOTENCY_CONFLICT: [409, "Ovaj prijem je već evidentiran sa drugačijim podacima. Osvežite prikaz prijema."],
  RECEIPT_COST_REASON_REQUIRED: [400, "Unesite razlog za izmenjenu ili nepotvrđenu nabavnu cenu."],
  RECEIPT_ALREADY_SENT: [409, "Prijem je već obrađen u Calculusu. Izmenu uskladite sa knjigovođom."],
  INVALID_FULFILLMENT_STAGE: [409, "Proverite prethodne korake prijema, pakovanja, fiskalizacije i plaćanja."],
  ORDER_CLOSED_OR_PAYMENT_REQUIRED: [409, "Porudžbina je zatvorena ili plaćanje još nije potvrđeno."],
  AUTOMATION_NOT_APPROVED: [409, "Korak čeka potvrdu Calculus podrške i knjigovođe."],
  INVALID_JOB_RETRY: [409, "Pre ponovnog pokušaja proverite sačuvane dokumente u Calculusu."],
  INVALID_JOB_MANUAL: [409, "Ručnu obradu možete evidentirati kada Calculus prenos nije u toku."],
  MANUAL_NOTE_REQUIRED: [400, "Unesite napomenu o ručno obavljenom koraku u Calculusu."],
  FULFILLMENT_CAPACITY: [503, "Evidencija nabavke je trenutno blizu kapaciteta. Pokušajte ponovo."],
  FISCAL_EVIDENCE_CHANGED: [409, "Potvrđeni fiskalni podaci su različiti. Proverite dokument sa knjigovođom."],
  CALCULUS_DOCUMENT_CHANGED: [409, "Dokument se promenio. Osvežite podatke i ponovite proveru."],
};
export function fulfillmentError(message: string): never {
  for (const [code, [status, text]] of Object.entries(failureMessages)) {
    if (message === code || message.startsWith(code + ":")) throw new HttpError(status, text);
  }
  return procurementError(message);
}

async function rpc<T = unknown>(db: AdminClient, method: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(method, args).abortSignal(AbortSignal.timeout(12_000));
  if (error) fulfillmentError(error.message);
  return data as T;
}

export function fulfillmentCodDueOverview(actorId: string) {
  return rpc(getAdminClient(), "fulfillment_cod_due_overview", { p_actor_id: actorId });
}

export function fulfillmentProcurementOverview(actorId: string) {
  return rpc(getAdminClient(), "fulfillment_procurement_overview", { p_actor_id: actorId });
}

export async function executeFulfillmentAction(actorId: string, body: Action) {
  const db = getAdminClient();
  const actor = { p_actor_id: actorId };
  switch (body.action) {
    case "ordered":
      return rpc(db, "admin_mark_supplier_orders_ordered", {
        ...actor, p_supplier: body.supplier, p_groups: body.groups, p_reference: body.reference ?? null,
      });
    case "receipt":
      return rpc(db, "admin_record_supplier_receipt", {
        ...actor, p_request_id: body.requestId, p_supplier: body.supplier, p_invoice_number: body.invoiceNumber,
        p_invoice_date: body.invoiceDate ?? null, p_order_reference: body.orderReference, p_note: body.note,
        p_items: body.items.map(item => ({
          order_item_id: item.orderItemId, group_version: item.groupVersion, quantity: item.quantity,
          unit_cost_net: item.unitCostNet, cost_override_reason: item.costOverrideReason,
        })),
      });
    case "edit_receipt":
      return rpc(db, "admin_update_supplier_receipt", {
        ...actor, p_receipt_id: body.receiptId, p_version: body.version, p_invoice_number: body.invoiceNumber,
        p_invoice_date: body.invoiceDate ?? null, p_order_reference: body.orderReference, p_note: body.note,
        p_items: body.items.map(item => ({
          order_item_id: item.orderItemId, unit_cost_net: item.unitCostNet, cost_override_reason: item.costOverrideReason,
        })),
      });
    case "stage":
      return rpc(db, "admin_set_fulfillment_stage", {
        ...actor, p_order_id: body.orderId, p_version: body.version, p_stage: body.stage,
      });
    case "shipment":
      return rpc(db, "admin_record_shipment", {
        ...actor, p_order_id: body.orderId, p_version: body.version, p_provider: body.provider,
        p_shipment_number: body.shipmentNumber, p_weight_grams: body.weightGrams,
      });
    case "shipment_return":
      return rpc(db, "admin_record_shipment_return", {
        ...actor, p_order_id: body.orderId, p_version: body.version, p_note: body.note,
      });
    case "manual":
      return rpc(db, "admin_mark_calculus_manual", { ...actor, p_kind: body.kind, p_target_id: body.targetId, p_note: body.note });
    case "retry":
      return rpc(db, "admin_retry_calculus_job", { ...actor, p_kind: body.kind, p_target_id: body.targetId });
    case "fiscal_tracking":
      return rpc(db, "admin_set_calculus_automation", { ...actor, p_step: "fiscal_tracking", p_enabled: body.enabled });
  }
}

export async function fulfillmentOrderOverview(db: AdminClient, actorId: string, orderIds: string[]) {
  if (!orderIds.length) return new Map<string, Record<string, unknown>>();
  const rows = await rpc<Array<Record<string, unknown>>>(db, "fulfillment_order_overview", { p_actor_id: actorId, p_order_ids: orderIds });
  if (!Array.isArray(rows)) throw new HttpError(503, "Pregled isporuke trenutno nije dostupan.");
  return new Map(rows.map(row => [String(row.order_id), row]));
}

export async function calculusFulfillmentSettings(db = getAdminClient()) {
  const { data, error } = await db.from("calculus_transfer_settings")
    .select("receipts_enabled,packing_enabled,fiscal_tracking_enabled,delivery_details_enabled,packed_mail_enabled")
    .eq("id", true).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
  if (error || !data) return null;
  return {
    receiptsEnabled: data.receipts_enabled === true, packingEnabled: data.packing_enabled === true,
    fiscalTrackingEnabled: data.fiscal_tracking_enabled === true, deliveryDetailsEnabled: data.delivery_details_enabled === true,
    shipmentEmailEnabled: data.packed_mail_enabled === true,
  };
}
