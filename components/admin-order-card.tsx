"use client";

// Feedback 11.12.2026: porudžbina u adminu kao red koji se otvara (kao u velikim
// prodavnicama): u zatvorenom redu odmah se vidi kome i gde ide paket i koliko se
// naplaćuje; otvoren red pokazuje artikle, kupca, plaćanje, nabavku i radnje.

import type { ReactNode } from "react";
import { ChevronDown, MapPin, MessageSquareText, Phone } from "lucide-react";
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
type CalculusBadge = { state: string; document_id?: string | null; document_number?: string | null } | null | undefined;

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
  onPrint,
  paymentNote,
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
  paymentNote?: ReactNode;
  children?: ReactNode;
}) {
  const detailsId = `admin-order-details-${id}`;
  const customer = order.customer;
  const payment = paymentInstruction(order);
  const displayAmount = payment.tone === "settled" || payment.tone === "reserved" ? order.payable_total : payment.collect;
  const shipping = procurementState(procurement);
  const recipient = addressLines(customer).join(", ");
  return (
    <div
      className={`account-admin-order admin-order-card${linked ? " is-linked-order" : ""}${open ? " is-open" : ""}`}
      data-admin-order-reference={order.reference}
      data-order-status={status}
      tabIndex={-1}
    >
      <div className="admin-order-summary">
        <div className="admin-order-id">
          <strong>{order.reference}</strong>
          <span>{orderDateTime(order.created_at)} · {itemCount(order)}</span>
        </div>
        <div className="admin-order-badges">
          <span className={`admin-order-badge is-status-${status}`}>{orderStatusNames[status] ?? status}</span>
          <span className={`admin-order-badge is-pay-${payment.tone}`}>
            {paymentMethodName(order.payment_method)} · {payment.short}
          </span>
          {shipping && <span className={`admin-order-badge is-proc-${shipping.key}`}>{shipping.label}</span>}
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
          <small>{payment.tone === "collect" ? "Za naplatu" : payment.tone === "settled" ? "Plaćeno" : payment.tone === "reserved" ? "Za proveru u banci" : "Ne slati"}</small>
          <strong>{typeof displayAmount === "number" && Number.isFinite(displayAmount) && displayAmount >= 0 ? rsd(displayAmount) : "—"}</strong>
        </div>
      </div>
      <div className="admin-order-recipient">
        <p>
          <MapPin size={15} aria-hidden="true" />
          <span>
            <b>{customer?.fullName || "Ime nije upisano"}</b>
            {customer?.billingCompany?.name && <> · {customer.billingCompany.name}</>}
            {" · "}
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
      {!open && (
        <p className="admin-order-items-line">
          {order.items.map((item) => `${item.quantity} × ${item.name}`).join(" · ")}
        </p>
      )}
      <div className="admin-order-toolbar">
        <button
          type="button"
          className="admin-order-toggle"
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={onToggle}
        >
          <ChevronDown size={17} aria-hidden="true" />
          {open ? "Sakrij detalje" : "Detalji: kupac, plaćanje, artikli i nabavka"}
        </button>
        <PrintButton onClick={onPrint} className="button button-light admin-order-print" />
      </div>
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
          {procurement && procurement.length > 0 && (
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
      <div className="admin-order-actions-area">{children}</div>
    </div>
  );
}
