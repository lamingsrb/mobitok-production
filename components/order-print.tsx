"use client";

// Feedback 11.12.2026 (video, porudžbina MT-B22436EB9E): u nabavci i porudžbinama
// mora da se vidi kome i na koju adresu ide paket, koliko se naplaćuje, i da se to
// odštampa. Isti prikaz i ista štampa koriste se u oba odeljka admina.

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Mail, MapPin, Phone, Printer } from "lucide-react";
import { prikazIznosa } from "@/lib/pricing";
import { SUPPLIER_CATALOGS } from "@/lib/supplier-source-types";
import type { PostExpressLabel } from "@/lib/post-express";
import { PostExpressBook, PostExpressLabels } from "./post-express-label";
import "./order-print.css";
import "./post-express-label.css";

export type ShippingCustomer = {
  fullName?: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  postalCode?: string;
  note?: string;
  billingCompany?: { name: string; pib: string };
};
export type PrintOrderItem = {
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  supplier?: string | null;
  supplier_label?: string | null;
  supplier_sku?: string | null;
  stock_confirmation_required?: boolean;
};
export type PrintOrder = {
  reference: string;
  created_at: string;
  demo?: boolean;
  status?: string;
  customer?: ShippingCustomer;
  payment_method?: string | null;
  payment_status?: string | null;
  fulfillment?: { cardDispatchUntil?: string | null; shipped_at?: string | null; packed_at?: string | null } | null;
  subtotal?: number | null;
  discount_percent?: number | null;
  total: number;
  delivery_fee_snapshot?: number | null;
  payable_total?: number | null;
  items: PrintOrderItem[];
};
type PrintMode = "sheet" | "list";

export type DispatchPrintData = {
  reference: string;
  recipient: string;
  address: string;
  postalCode: string;
  city: string;
  phone: string;
  paymentMethod: string;
  collect: number;
  provider: string;
  weightGrams: number | null;
  shipmentNumber: string | null;
};

export function dispatchRows(data: DispatchPrintData): [string, string][] {
  return [
    ["Porudžbina", data.reference],
    ["Kurirska služba", data.provider],
    ["Primalac", data.recipient],
    ["Ulica i broj", data.address],
    ["Poštanski broj", data.postalCode],
    ["Mesto", data.city],
    ["Telefon", data.phone],
    ["Način plaćanja", data.paymentMethod],
    ["Otkupnina", rsd(data.collect)],
    ...(data.weightGrams === null ? [] : [["Masa paketa", data.weightGrams + " g"] as [string, string]]),
    ...(data.shipmentNumber ? [["Broj pošiljke", data.shipmentNumber] as [string, string]] : []),
  ];
}

const known = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
export const rsd = (value: number) => `${prikazIznosa(value)} RSD`;
const methodNames: Record<string, string> = {
  cod: "Pouzećem",
  card: "Platnom karticom",
  ips_qr: "QR uplatom na račun",
};
export const paymentMethodName = (method?: string | null) => methodNames[method || "cod"] ?? "Plaćanje";

export function orderDateTime(value: string | Date) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  return new Intl.DateTimeFormat("sr-Latn-RS", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Belgrade",
  }).format(parsed);
}

/** Iznos porudžbine sa dostavom; starije porudžbine nemaju zabeleženu dostavu. */
export function orderAmountDue(order: PrintOrder) {
  return known(order.payable_total) ? order.payable_total : Number(order.total);
}

/**
 * Šta kurir naplaćuje: ceo iznos kod pouzeća, ništa kad je plaćanje potvrđeno.
 * Potvrđena rezervacija kartice ima rok za otpremu. QR zahteva evidentiranu uplatu.
 */
export function paymentInstruction(order: Pick<PrintOrder, "payment_method" | "payment_status" | "payable_total" | "total" | "demo" | "fulfillment">): {
  label: string;
  short: string;
  collect: number | null;
  tone: "collect" | "settled" | "reserved" | "hold";
} {
  const method = order.payment_method || (order.demo ? "cod" : null);
  const status = order.payment_status || (order.demo ? "unpaid" : null);
  if (status && ["refunded", "refund_pending"].includes(status))
    return { label: "Povraćaj novca — ne slati", short: "povraćaj", collect: null, tone: "hold" };
  if (status === "paid" && method && Object.hasOwn(methodNames, method))
    return { label: `Plaćeno ${method === "cod" ? "" : `(${paymentMethodName(method).toLowerCase()}) `}— ne naplaćivati`, short: "plaćeno", collect: 0, tone: "settled" };
  if (method === "cod" && status === "unpaid") {
    const collect = known(order.payable_total) ? order.payable_total : order.demo && known(order.total) ? order.total : null;
    if (collect !== null)
      return { label: "Naplatiti pri preuzimanju", short: "naplata pri preuzimanju", collect, tone: "collect" };
    return { label: "Otkupnina nije potvrđena — ne slati", short: "čeka iznos", collect: null, tone: "hold" };
  }
  if (method === "card" && status === "authorized") {
    if (order.fulfillment?.shipped_at)
      return { label: "Bez otkupnine. Proverite naplatu u banci.", short: "proveri naplatu", collect: 0, tone: "reserved" };
    const deadline = order.fulfillment?.cardDispatchUntil;
    if (deadline && Date.parse(deadline) > Date.now() && known(order.payable_total) && order.payable_total > 0)
      return { label: "Kartica rezervisana do " + orderDateTime(deadline) + ". Bez otkupnine. Naplata posle predaje kuriru.",
        short: "rezervisano", collect: 0, tone: "reserved" };
    return { label: "Proverite rok rezervacije u banci pre slanja.", short: "proveri rezervaciju", collect: null, tone: "hold" };
  }
  return { label: `${method ? paymentMethodName(method) : "Plaćanje"} — uplata još nije potvrđena, ne slati`, short: "čeka uplatu", collect: null, tone: "hold" };
}

export function supplierName(item: Pick<PrintOrderItem, "supplier" | "supplier_label">) {
  return item.supplier_label || SUPPLIER_CATALOGS.find(({ id }) => id === item.supplier)?.label || "";
}

export function addressLines(customer?: ShippingCustomer) {
  const place = [customer?.postalCode, customer?.city].filter((part) => part?.trim()).join(" ");
  return [customer?.address, place].filter((line): line is string => Boolean(line?.trim()));
}

export function phoneHref(phone: string) {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

/** Podaci za slanje, vidljivi bez otvaranja forme za izmenu. */
export function ShippingDetails({ order, title = "Kupac i isporuka" }: { order: PrintOrder; title?: string }) {
  const customer = order.customer;
  const lines = addressLines(customer);
  const payment = paymentInstruction(order);
  return (
    <section className="order-ship" aria-label={title} data-testid="shipping-details">
      <div className="order-ship-who">
        <h4>{title}</h4>
        <strong className="order-ship-name">{customer?.fullName || "Ime nije upisano"}</strong>
        {customer?.billingCompany?.name && (
          <span className="order-ship-company">
            {customer.billingCompany.name}
            {customer.billingCompany.pib && ` · PIB ${customer.billingCompany.pib}`}
          </span>
        )}
        <p className="order-ship-address">
          <MapPin size={15} aria-hidden="true" />
          <span>
            {lines.length ? lines.map((line) => <span key={line}>{line}</span>) : <span>Adresa nije upisana</span>}
          </span>
        </p>
        {customer?.phone && (
          <a className="order-ship-contact" href={phoneHref(customer.phone)}>
            <Phone size={15} aria-hidden="true" /> {customer.phone}
          </a>
        )}
        {customer?.email && (
          <a className="order-ship-contact" href={`mailto:${customer.email}`}>
            <Mail size={15} aria-hidden="true" /> {customer.email}
          </a>
        )}
        {customer?.note && <p className="order-ship-note"><b>Napomena kupca:</b> {customer.note}</p>}
      </div>
      <div className={`order-ship-pay is-${payment.tone}`} data-testid="shipping-payment">
        <span>{paymentMethodName(order.payment_method)}</span>
        <small>{payment.label}</small>
        <strong>{payment.collect === null ? "NE SLATI" : rsd(payment.collect)}</strong>
        {known(order.delivery_fee_snapshot) && (
          <small>{order.delivery_fee_snapshot > 0 ? `Uključena dostava ${rsd(order.delivery_fee_snapshot)}` : "Dostava bez naplate"}</small>
        )}
      </div>
    </section>
  );
}

export function orderTotals(order: PrintOrder) {
  const itemsSum = order.items.reduce((sum, item) => sum + Number(item.line_total), 0);
  const subtotal = known(order.subtotal) ? order.subtotal : itemsSum;
  const discount = known(order.discount_percent) && order.discount_percent > 0 ? Math.max(0, subtotal - Number(order.total)) : 0;
  return { subtotal, discount, delivery: known(order.delivery_fee_snapshot) ? order.delivery_fee_snapshot : null, due: orderAmountDue(order) };
}

export function OrderTotals({ order, className = "order-print-totals" }: { order: PrintOrder; className?: string }) {
  const totals = orderTotals(order);
  return (
    <dl className={className}>
      <div><dt>Artikli</dt><dd>{rsd(totals.subtotal)}</dd></div>
      {totals.discount > 0 && (
        <div><dt>Popust {prikazIznosa(order.discount_percent!)}%</dt><dd>−{rsd(totals.discount)}</dd></div>
      )}
      <div><dt>Dostava</dt><dd>{totals.delivery === null ? "nije zabeležena" : rsd(totals.delivery)}</dd></div>
      <div className="is-total"><dt>Ukupno</dt><dd>{known(order.payable_total) || order.demo ? rsd(totals.due) : "Nije potvrđeno"}</dd></div>
    </dl>
  );
}

function Sheet({ order, printedAt }: { order: PrintOrder; printedAt: Date }) {
  const customer = order.customer;
  const payment = paymentInstruction(order);
  return (
    <article className="order-print-sheet" data-reference={order.reference}>
      {order.demo && <p className="order-print-demo">TEST PORUDŽBINA — NE SLATI</p>}
      <header className="order-print-header">
        <div>
          <b className="order-print-brand">MOBITOK</b>
          <span>Nalog za slanje</span>
        </div>
        <div className="order-print-ref">
          <strong>{order.reference}</strong>
          <span>Poručeno {orderDateTime(order.created_at)}</span>
          <span>Odštampano {orderDateTime(printedAt)}</span>
        </div>
      </header>
      <div className="order-print-parties">
        <section className="order-print-recipient">
          <h2>Primalac</h2>
          <p className="order-print-name">{customer?.fullName || "—"}</p>
          {customer?.billingCompany?.name && (
            <p>{customer.billingCompany.name}{customer.billingCompany.pib && ` · PIB ${customer.billingCompany.pib}`}</p>
          )}
          {addressLines(customer).map((line) => <p className="order-print-address" key={line}>{line}</p>)}
          {customer?.phone && <p>Tel: {customer.phone}</p>}
          {customer?.email && <p>E-mail: {customer.email}</p>}
        </section>
        <section className={`order-print-collect is-${payment.tone}`}>
          <h2>{payment.tone === "collect" ? "Za naplatu" : "Plaćanje"}</h2>
          <p className="order-print-amount">{payment.collect === null ? "NE SLATI" : rsd(payment.collect)}</p>
          <p className="order-print-instruction">{payment.label}</p>
          <p>{paymentMethodName(order.payment_method)}</p>
        </section>
      </div>
      {customer?.note && <p className="order-print-note"><b>Napomena kupca:</b> {customer.note}</p>}
      <table className="order-print-items">
        <thead>
          <tr>
            <th scope="col">#</th>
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
              <td>{index + 1}</td>
              <td>{item.name}</td>
              <td>{[item.supplier_sku, supplierName(item)].filter(Boolean).join(" · ") || "—"}</td>
              <td className="is-num">{item.quantity}</td>
              <td className="is-num">{rsd(Number(item.unit_price))}</td>
              <td className="is-num">{rsd(Number(item.line_total))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <OrderTotals order={order} />
      <footer className="order-print-sign">
        <span>Spakovao: ____________________</span>
        <span>Predato kuriru: ____________________</span>
      </footer>
    </article>
  );
}

function DispatchSheet({ data, printedAt }: { data: DispatchPrintData; printedAt: Date }) {
  return (
    <article className="order-print-sheet order-print-dispatch" data-reference={data.reference}>
      <header className="order-print-header">
        <div><b className="order-print-brand">MOBITOK</b><span>Nalog za slanje</span></div>
        <div className="order-print-ref"><strong>{data.reference}</strong><span>Odštampano {orderDateTime(printedAt)}</span></div>
      </header>
      <p className="order-print-dispatch-note">Pripremni podaci za unos u portal kurirske službe i izradu njihove adresnice.</p>
      <dl className="order-print-dispatch-fields">
        {dispatchRows(data).map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
    </article>
  );
}

function orderCount(count: number) {
  const lastTwo = count % 100;
  const last = count % 10;
  if (last === 1 && lastTwo !== 11) return `${count} porudžbina`;
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return `${count} porudžbine`;
  return `${count} porudžbina`;
}

function List({ orders, printedAt }: { orders: PrintOrder[]; printedAt: Date }) {
  const collect = orders.reduce((sum, order) => sum + (order.demo ? 0 : paymentInstruction(order).collect ?? 0), 0);
  return (
    <article className="order-print-list">
      <header className="order-print-header">
        <div>
          <b className="order-print-brand">MOBITOK</b>
          <span>Spisak za slanje</span>
        </div>
        <div className="order-print-ref">
          <strong>{orderCount(orders.length)}</strong>
          <span>Odštampano {orderDateTime(printedAt)}</span>
        </div>
      </header>
      <table className="order-print-items">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Porudžbina</th>
            <th scope="col">Primalac i adresa</th>
            <th scope="col">Artikli</th>
            <th scope="col" className="is-num">Za naplatu</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order, index) => {
            const payment = paymentInstruction(order);
            return (
              <tr key={order.reference} data-reference={order.reference}>
                <td>{index + 1}</td>
                <td>
                  <b>{order.reference}</b>
                  <span>{orderDateTime(order.created_at)}</span>
                  {order.demo && <span className="order-print-flag">TEST — ne slati</span>}
                </td>
                <td>
                  <b>{order.customer?.fullName || "—"}</b>
                  {addressLines(order.customer).map((line) => <span key={line}>{line}</span>)}
                  {order.customer?.phone && <span>Tel: {order.customer.phone}</span>}
                  {order.customer?.note && <span className="order-print-flag">Napomena: {order.customer.note}</span>}
                </td>
                <td>
                  {order.items.map((item, itemIndex) => (
                    <span key={`${itemIndex}-${item.name}`}>{item.quantity} × {item.name}</span>
                  ))}
                </td>
                <td className="is-num">
                  <b>{payment.collect === null ? "NE SLATI" : rsd(payment.collect)}</b>
                  <span>{payment.label}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <dl className="order-print-totals">
        <div className="is-total"><dt>Ukupno za naplatu pouzećem</dt><dd>{rsd(collect)}</dd></div>
      </dl>
    </article>
  );
}

/**
 * Štampa preko pregledača: sadržaj se privremeno doda kao poslednji element u body,
 * a stil za štampu (samo dok je html.mh-printing) sakrije sve ostalo na strani.
 * Obična štampa strane (Ctrl+P) ostaje nepromenjena.
 */
export function useOrderPrint() {
  const [job, setJob] = useState<
    { kind: "orders"; orders: PrintOrder[]; mode: PrintMode; at: Date } |
    { kind: "dispatch"; data: DispatchPrintData; at: Date } |
    { kind: "post"; labels: PostExpressLabel[]; mode: "labels" | "book"; at: Date } | null
  >(null);
  useEffect(() => {
    if (!job) return;
    const root = document.documentElement;
    root.classList.add("mh-printing");
    let cleanup = 0;
    // Neki pregledači javljaju kraj štampe pre nego što preuzmu sadržaj; kratko sačekaj.
    const finish = () => { cleanup = window.setTimeout(() => setJob(null), 400); };
    window.addEventListener("afterprint", finish, { once: true });
    const timer = window.setTimeout(() => window.print(), 60);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(cleanup);
      window.removeEventListener("afterprint", finish);
      root.classList.remove("mh-printing");
    };
  }, [job]);
  const printOrders = useCallback((orders: PrintOrder[], mode: PrintMode = "sheet") => {
    if (orders.length) setJob({ kind: "orders", orders, mode, at: new Date() });
  }, []);
  const printDispatch = useCallback((data: DispatchPrintData) => {
    setJob({ kind: "dispatch", data, at: new Date() });
  }, []);
  const printPost = useCallback((labels: PostExpressLabel[], mode: "labels" | "book") => {
    if (labels.length) setJob({ kind: "post", labels, mode, at: new Date() });
  }, []);
  const view = job
    ? createPortal(
        <div className="mh-print-root" data-testid="order-print" data-mode={job.kind === "dispatch" ? "dispatch" : job.mode}>
          {job.kind === "dispatch"
            ? <DispatchSheet data={job.data} printedAt={job.at} />
            : job.kind === "post"
              ? job.mode === "labels" ? <PostExpressLabels labels={job.labels} />
                : <PostExpressBook labels={job.labels} printedAt={orderDateTime(job.at)} />
            : job.mode === "list"
              ? <List orders={job.orders} printedAt={job.at} />
              : job.orders.map((order) => <Sheet key={order.reference} order={order} printedAt={job.at} />)}
        </div>,
        document.body,
      )
    : null;
  return { printOrders, printDispatch, printPost, view };
}

export function PrintButton({ onClick, label = "Štampaj nalog za slanje", className = "button button-light", disabled = false }: {
  onClick: () => void;
  label?: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button className={className} type="button" onClick={onClick} disabled={disabled}>
      <Printer size={16} aria-hidden="true" />
      {label}
    </button>
  );
}
