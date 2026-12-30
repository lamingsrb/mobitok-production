"use client";

// Feedback 11.12.2026: porudžbina u adminu kao red koji se otvara (kao u velikim
// prodavnicama): u zatvorenom redu odmah se vidi kome i gde ide paket i koliko se
// naplaćuje; otvoren red pokazuje artikle, kupca, plaćanje, nabavku i radnje.

import type { ReactNode } from "react";
import type { OrderShortcut } from "./admin-orders-workspace";
import { cardStatus } from "./admin-order-payment";
import { ChevronDown, MapPin, MessageSquareText, Phone, Truck } from "lucide-react";
import {
  OrderTotals,
  PrintButton,
  ShippingDetails,
  addressLines,
  orderDateTime,
  paymentInstruction,
  paymentMethodName,
  phoneHref,
  rsd,
  supplierName,
  type PrintOrder,
} from "./order-print";
import "./admin-order-card.css";

export type ProcurementSummary = { status: string; supplier?: string | null; supplier_label?: string | null };
type CalculusBadge = { state: string; buyer_status?: string | null; document_id?: string | null; document_number?: string | null } | null | undefined;

const orderStatusNames: Record<string, string> = {
  received: "Primljena",
  reviewing: "U obradi",
  completed: "Završena",
  cancelled: "Otkazana",
};
const procurementNames: Record<string, string> = {
  pending: "Za nabavku",
  ordered: "Poručeno",
  confirmed: "Dobavljač poslao",
  partially_received: "Delimično primljeno",
  received: "Primljeno",
  issue: "Problem u nabavci",
  cancelled: "Otkazano",
};
const calculusNames: Record<string, string> = {
  queued: "Calculus: u redu",
  sending: "Calculus: slanje",
  exported: "Calculus: dokument",
  review_required: "Calculus: provera",
  blocked: "Calculus: provera",
};

/** Jedno stanje isporuke za ceo red: najhitnije stanje među dobavljačima. */
export function procurementState(groups?: ProcurementSummary[] | null) {
  const active = (groups ?? []).filter((group) => group.status !== "cancelled");
  if (!groups?.length) return null;
  if (!active.length) return { key: "cancelled", label: "Nabavka otkazana" };
  for (const key of ["issue", "pending", "ordered", "confirmed", "partially_received"]) {
    if (active.some((group) => group.status === key)) return { key, label: procurementNames[key] };
  }
  return { key: "received", label: "Roba primljena" };
}

function itemCount(order: PrintOrder) {
  const count = order.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  return `${count} ${count === 1 ? "artikal" : count >= 2 && count <= 4 ? "artikla" : "artikala"}`;
}

export default function AdminOrderCard({
  id,
  order,
  status,
  procurement,
  calculus,
  linked,
  open,
  onToggle,
  onPrint, onHandoff, handoffDisabled, sent,
  paymentNote, paymentAction, selected, onSelect, next,
  children,
}: {
  id: string;
  order: PrintOrder;
  status: string;
  procurement?: ProcurementSummary[] | null;
  calculus?: CalculusBadge;
  linked: boolean;
  open: boolean;
  onToggle: () => void;
  onPrint: () => void;
  onHandoff?: () => void;
  handoffDisabled?: boolean;
  sent?: boolean;
  paymentNote?: ReactNode;
  paymentAction?: ReactNode;
  selected: boolean;
  onSelect?: () => void;
  next: OrderShortcut;
  children?: ReactNode;
}) {
  const detailsId = `admin-order-details-${id}`;
  const customer = order.customer;
  const payment = paymentInstruction(order);
  const card = order.payment_method === "card" && !order.demo;
  const badge = card && (status === "cancelled" || !["paid", "authorized"].includes(order.payment_status ?? ""))
    ? cardStatus(order.payment_status) : payment.short;
  const displayAmount = payment.tone === "collect" ? payment.collect : order.payable_total;
  const shipping = status === "cancelled" || order.fulfillment?.packed_at ? null : procurementState(procurement);
  const recipient = addressLines(customer).join(", ");
  function jump() {
    if (next.to === "details") return onToggle();
    if (!open) onToggle();
    // Shortcuts only reveal controls. Saving a parcel, payment or stage needs its own confirmation.
    requestAnimationFrame(() => {
      const area = document.getElementById(detailsId)?.parentElement;
      if (!area) return;
      const selector = {
        post: "button[data-open-post-express]",
        payment: ".admin-order-payment[tabindex], .admin-order-payment .aop-button, .admin-order-payment a",
        stage: ".order-fulfillment-primary",
        shipping: ".order-shipment-preparation, .order-fulfillment",
        details: ".admin-order-details",
      }[next.to];
      const target = area.querySelector<HTMLElement>(selector) ??
        area.querySelector<HTMLElement>(".order-fulfillment, .admin-order-details");
      if (!target) return;
      if ((target.matches("button[data-open-post-express]") || target.matches(".aop-button")) &&
        target.getAttribute("aria-expanded") === "false") target.click();
      if (!target.matches("button, a")) target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    });
  }
  return (
    <div
      className={`account-admin-order admin-order-card${linked ? " is-linked-order" : ""}${open ? " is-open" : ""}`}
      data-admin-order-reference={order.reference}
      data-order-status={status}
      data-selected={selected}
      tabIndex={-1}
    >
      <div className="admin-order-summary">
        <input type="checkbox" className="order-select" checked={selected} onChange={onSelect}
          disabled={!onSelect} aria-label={`Izaberi ${order.reference}`} />
        <div className="admin-order-id">
          <button type="button" aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>
            {order.reference}
          </button>
          <span>{orderDateTime(order.created_at)} · {itemCount(order)}</span>
        </div>
        <div className="admin-order-recipient">
          <p>
            <MapPin size={15} aria-hidden="true" />
            <span>
              <b>{customer?.fullName || "Ime nije upisano"}</b>
              {customer?.billingCompany?.name && <> · {customer.billingCompany.name}</>}
              <br />
              {recipient || "Adresa nije upisana"}
            </span>
          </p>
          {customer?.phone && (
            <a href={phoneHref(customer.phone)}>
              <Phone size={14} aria-hidden="true" /> {customer.phone}
            </a>
          )}
          {customer?.note && (
            <span className="admin-order-has-note" title={customer.note}>
              <MessageSquareText size={14} aria-hidden="true" /> Napomena kupca
            </span>
          )}
        </div>

        <p className="admin-order-items-line">
          {order.items.map((item) => `${item.quantity} × ${item.name}`).join(" · ")}
        </p>

        <div className="admin-order-badges">
          <span className={`admin-order-badge is-status-${status}`}>{sent ? "Poslato" : orderStatusNames[status] ?? status}</span>
          <span className={`admin-order-badge is-pay-${status === "cancelled" && !card ? "closed" : payment.tone}`}>
            {paymentMethodName(order.payment_method)}{(card || status !== "cancelled") && <> · {badge}</>}
          </span>
          {shipping && <span className={`admin-order-badge is-proc-${shipping.key}`}>{shipping.label}</span>}
          {status !== "cancelled" && ["check", "unconfirmed"].includes(calculus?.buyer_status ?? "") &&
            <span className="admin-order-badge is-calculus-blocked">Proveri komitenta</span>}
          {calculus && (
            <span className={`admin-order-badge is-calculus-${calculus.state}`}>
              {calculusNames[calculus.state] ?? "Calculus"}
              {calculus.state === "exported" && (calculus.document_number || calculus.document_id)
                ? ` ${calculus.document_number || `#${calculus.document_id}`}`
                : ""}
            </span>
          )}
          {order.demo && <span className="admin-order-badge is-demo">Demo</span>}
        </div>
        <div className={`admin-order-due is-${payment.tone}`}>
          <small>{status === "cancelled" ? "Otkazana" : status === "completed" ? "Ukupno" : payment.tone === "collect" ? "Za naplatu" : payment.tone === "settled" ? "Plaćeno" : payment.tone === "reserved" ? "Za proveru u banci" : "Ne slati"}</small>
          <strong>{typeof displayAmount === "number" && Number.isFinite(displayAmount) && displayAmount >= 0 ? rsd(displayAmount) : "—"}</strong>
        </div>
        <div className={onHandoff ? "admin-order-toolbar has-handoff" : "admin-order-toolbar"}>
          {onHandoff &&
            <button type="button" className="order-handoff" onClick={onHandoff} disabled={handoffDisabled}
              aria-label={"Predato kuriru · " + order.reference}>
              <Truck size={17} aria-hidden="true" /> Predato kuriru
            </button>}
          <button type="button" className={next.warning ? "order-next is-warning" : "order-next"}
            onClick={jump}>{next.label}</button>
          <button
            type="button"
            className="admin-order-toggle"
            aria-label={open ? "Sakrij detalje" : "Detalji: kupac, plaćanje, artikli i nabavka"}
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={onToggle}
          >
            <ChevronDown size={17} aria-hidden="true" />
          </button>
          <PrintButton onClick={onPrint} disabled={status === "cancelled"} className="button button-light admin-order-print" />
        </div>
      </div>
      <div className="order-actions-payment" hidden={!open}>{paymentAction}</div>
      <div className="admin-order-details" id={detailsId} hidden={!open}>
        <div className="admin-order-main">
          <h4>Artikli</h4>
          <div className="admin-order-table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Artikal</th>
                  <th scope="col">Šifra · dobavljač</th>
                  <th scope="col" className="is-num">Kom.</th>
                  <th scope="col" className="is-num">Cena</th>
                  <th scope="col" className="is-num">Iznos</th>
                </tr>
              </thead>
              <tbody>
                {order.items.map((item, index) => (
                  <tr key={`${index}-${item.name}`}>
                    <td>
                      {item.name}
                      {item.stock_confirmation_required && <small>Proverite dostupnost pre slanja</small>}
                    </td>
                    <td>{[item.supplier_sku, supplierName(item)].filter(Boolean).join(" · ") || "—"}</td>
                    <td className="is-num">{item.quantity}</td>
                    <td className="is-num">{rsd(Number(item.unit_price))}</td>
                    <td className="is-num">{rsd(Number(item.line_total))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <OrderTotals order={order} className="admin-order-totals" />
        </div>
        <aside className="admin-order-side">
          <ShippingDetails order={order} />
          {paymentNote && <div className="admin-order-payment-note">{paymentNote}</div>}
          {!order.fulfillment?.packed_at && procurement && procurement.length > 0 && (
            <section className="admin-order-procurement" aria-label="Nabavka po dobavljačima">
              <h4>Nabavka</h4>
              <ul>
                {procurement.map((group, index) => (
                  <li key={`${group.supplier ?? index}`}>
                    <span>{supplierName(group) || "Bez dobavljača"}</span>
                    <b className={`is-proc-${group.status}`}>{procurementNames[group.status] ?? group.status}</b>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
      <div className="admin-order-actions-area" hidden={!open}>{children}</div>
    </div>
  );
}
