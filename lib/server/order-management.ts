import { createHash } from "node:crypto";
import { mejlPodesen, otkazivanjePorudzbine, posalji } from "./mail";
import { getAdminClient, HttpError } from "./supabase";
import { procurementError } from "./procurement";

export const ORDER_REFERENCE = /^MT-[0-9A-F]{10}$/;
const CANCELLATION_SEED = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function guestCancellationPath(reference: string, seed: string): string | undefined {
  if (!ORDER_REFERENCE.test(reference) || !CANCELLATION_SEED.test(seed)) return;
  const token = createHash("sha256").update(`mobitok-guest-cancel-v1:${seed.toLowerCase()}`).digest("hex");
  // A fragment is not sent in the HTTP request, Referer, or access log.
  return `/otkazivanje-porudzbine#${reference}/${token}`;
}

type OrderGate = {
  status: string;
  payment_method: string;
  payment_status: string;
  supplier_orders?: { status: string }[] | null;
  order_fulfillments?: { packed_at?: string | null } | { packed_at?: string | null }[] | null;
};

export function orderUnfulfilled(order: OrderGate) {
  const packed = Array.isArray(order.order_fulfillments) ? order.order_fulfillments.some(f => f.packed_at) : order.order_fulfillments?.packed_at;
  return !packed && (order.status === "received" || order.status === "reviewing") &&
    (order.supplier_orders ?? []).every(group => group.status === "pending" || group.status === "cancelled");
}

export function orderUnpaidCod(order: OrderGate) {
  return order.payment_method === "cod" && order.payment_status === "unpaid";
}

// Od 11.12.2026 nacrt u Calculusu ne sprečava otkazivanje: posle otkazivanja aplikacija
// briše nezavršen nacrt (calculus-transfer.ts). Čeka se samo prenos koji je upravo u toku.
export function cancellationDocumentLocked(documents: unknown, queue: unknown) {
  const exportRows = Array.isArray(documents) ? documents : documents ? [documents] : [];
  const queueRows = Array.isArray(queue) ? queue : queue ? [queue] : [];
  return exportRows.some(row => row?.state === "sending") || queueRows.some(row => row?.state === "processing");
}

export function orderManagementError(message: string, customer = false): never {
  if (message.includes("NOT_FOUND")) throw new HttpError(404, "Porudžbina nije pronađena ili veza nije važeća.");
  if (customer && /CUSTOMER_CANCELLATION_UNAVAILABLE|PROCUREMENT_IN_PROGRESS|ORDER_DOCUMENT_EXISTS/.test(message))
    throw new HttpError(409, "Ovu porudžbinu više ne možeš otkazati preko sajta. Kontaktiraj MOBITOK sa brojem porudžbine.");
  if (message.includes("ORDER_DOCUMENT_EXISTS")) throw new HttpError(409, "Porudžbina ima nacrt u Calculusu ili se upravo prenosi. Za izmenu prvo kliknite „Obriši nacrt iz Calculusa“ na porudžbini; posle izmene nacrt se pravi ponovo.");
  if (message.includes("ORDER_EDIT_CONFLICT")) throw new HttpError(409, "Porudžbina je u međuvremenu promenjena. Osvežite podatke pa pokušajte ponovo.");
  if (message.includes("ORDER_EDIT_NOT_ALLOWED")) throw new HttpError(409, "Porudžbinu više nije moguće izmeniti. Proverite status nabavke, plaćanja i prenosa u Calculus.");
  if (message.includes("ORDER_EDIT_INVALID")) throw new HttpError(400, "Proverite podatke i količine. Najmanje jedan artikal mora ostati u porudžbini.");
  if (/STOCK_UNAVAILABLE|STALE_SUPPLIER_STOCK|SUPPLIER_NOT_READY/.test(message))
    throw new HttpError(409, "Veću količinu ne možemo da potvrdimo iz trenutnih podataka o zalihama.");
  if (/lock timeout|55P03/.test(message)) throw new HttpError(503, "Porudžbina se trenutno obrađuje. Pokušajte ponovo za trenutak.");
  if (customer) throw new HttpError(503, "Otkazivanje trenutno nije dostupno. Proveri status porudžbine pre novog pokušaja.");
  return procurementError(message);
}

export async function sendOrderCancellation(orderId: string, reference: string) {
  if (!mejlPodesen()) return;
  try {
    const admin = getAdminClient(AbortSignal.timeout(8000));
    const [{ data: row }, { data: shop }] = await Promise.all([
      admin.from("orders").select("customer,payment_method,payment_status,payable_total,delivery_fee_snapshot")
        .eq("id", orderId).eq("status", "cancelled").eq("demo", false).maybeSingle(),
      admin.from("shop_settings").select("contact_email").eq("id", true).maybeSingle(),
    ]);
    if (!row) return;
    const customer = row.customer as { email?: unknown; fullName?: unknown } | null;
    const email = typeof customer?.email === "string" ? customer.email.trim() : "";
    const contact = String(shop?.contact_email ?? "").trim() || undefined;
    if (!email) return;
    const result = await posalji({ to: email, replyTo: contact, ...otkazivanjePorudzbine({
      reference, fullName: String(customer?.fullName ?? "").trim(), kontakt: contact,
      placanje: { method: row.payment_method, status: row.payment_status, payableTotal: row.payable_total, deliveryFee: row.delivery_fee_snapshot },
    }) });
    if (!result.sent) console.error("Mejl o otkazivanju nije poslat", { reference, reason: result.reason });
  } catch {
    console.error("Mejl o otkazivanju nije poslat", { reference });
  }
}
