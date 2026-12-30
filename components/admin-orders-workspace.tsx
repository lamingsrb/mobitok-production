"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, ClipboardList, Filter, RefreshCw, Search, Truck, X } from "lucide-react";
import { belgradeDay } from "@/lib/post-express";
import type { Order } from "./account-panel";
import { canPackOrder, postExpressPending } from "./order-fulfillment";
import { paymentInstruction } from "./order-print";
import "./admin-orders-workspace.css";

const views = {
  active: "Aktivne", payment: "Čeka uplatu", dispatch: "Za slanje", sent: "Poslate",
  completed: "Završene", cancelled: "Otkazane", all: "Sve",
};
type OrderView = keyof typeof views;
export type BatchStage = "packed" | "shipped";
function inView(order: Order, view: OrderView) {
  const stage = order.fulfillment?.stage;
  if (view === "all") return true;
  if (order.status === "cancelled" || stage === "cancelled") return view === "cancelled";
  if (order.status === "completed" || stage === "returned") return view === "completed";
  if (stage === "shipped" || stage === "delivered") return view === "sent";
  if (view === "payment") return paymentInstruction(order).tone === "hold";
  if (view === "dispatch") return !order.demo && paymentInstruction(order).tone !== "hold" &&
    (stage === "fiscalized" || stage === "label_created" ||
      (canPackOrder(order) && !!order.fulfillment?.fiscal_number && !!order.calculus_export?.document_id &&
        order.fulfillment.fiscal_document_id === order.calculus_export.document_id));
  return view === "active";
}
export const canPrepare = (order: Order) => inView(order, "active") && paymentInstruction(order).tone !== "hold";
export function batchReady(order: Order, stage: BatchStage) {
  const f = order.fulfillment;
  if (!f || order.demo || !canPrepare(order)) return false;
  return stage === "packed" ? canPackOrder(order) :
    (f.stage === "fiscalized" || f.stage === "label_created") && f.canShip === true &&
    !f.shipped_at && !postExpressPending(order) && !order.supplier_orders?.some(group => group.status === "issue");
}

export type OrderShortcut = { label: string; to: "details" | "post" | "payment" | "stage" | "shipping"; warning?: boolean };
export function shortcut(order: Order): OrderShortcut {
  const f = order.fulfillment;
  if (!order.demo && order.payment_method === "card" &&
      (order.status === "cancelled" || order.payment_status === "review_required")) {
    return { label: "Proveri uplatu", to: "payment", warning: order.payment_status !== "refunded" };
  }
  if (!inView(order, "active") || order.demo)
    return { label: f?.stage === "returned" ? "Vraćeno" : f?.stage === "shipped" ? "Prati isporuku" : "Detalji", to: "details" };
  if (order.payment_method === "ips_qr" && order.payment_status !== "paid")
    return { label: order.payment_status === "pending" && order.bank_transfer?.status === "pending" &&
      order.bank_transfer.amount_minor === Math.round(Number(order.payable_total) * 100) &&
      Date.parse(order.bank_transfer.expires_at) > Date.now() ? "Evidentiraj uplatu" : "Proveri uplatu",
      to: "payment", warning: true };
  if (paymentInstruction(order).tone === "hold")
    return { label: "Proveri plaćanje", to: "payment", warning: true };
  if (f?.stage === "fiscalized" && f.canRecordShipment && !f.shipment_number &&
      (!f.shipment_provider || f.shipment_provider === "post_express")) {
    const status = order.post_express?.status;
    if (status === "review") return { label: "Proveri u Pošti", to: "post", warning: true };
    if (postExpressPending(order)) return { label: "Pošta · obrada", to: "post" };
    if (status === "failed") return { label: "Post Express · greška", to: "post", warning: true };
    return { label: status === "saved" ? "Nacrt u Pošti" : "Post Express", to: "post" };
  }
  if (f?.stage === "label_created") return { label: "Adresnica", to: "shipping" };
  if (f?.stage === "fiscalized") return { label: "Isporuka", to: "shipping" };
  if (canPackOrder(order)) return { label: "Pakovanje", to: "stage" };
  if (f?.stage === "packed") return { label: "Fiskalni račun", to: "shipping" };
  return { label: "Pregled", to: "details" };
}

function normalized(value: string) {
  return value.toLowerCase().replaceAll("đ", "dj").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zа-яђјљњћџ0-9]/gu, "");
}
function matches(order: Order, terms: string[]) {
  if (!terms.length) return true;
  const c = order.customer;
  const data = [order.reference, c?.fullName, c?.billingCompany?.name, c?.billingCompany?.pib, c?.address, c?.city,
    c?.phone, c?.phone?.replace(/^\+381/, "0"), c?.email, c?.postalCode, order.fulfillment?.shipment_number,
    order.fulfillment?.fiscal_number, order.calculus_export?.document_number, order.bank_transfer?.reference,
    ...(order.card_attempts?.map(attempt => attempt.gateway_order_id) ?? []),
    ...(order.order_items?.flatMap(i => [i.name, i.supplier_sku, i.supplier_label]) ?? [])]
    .filter(Boolean).map(value => normalized(String(value)));
  return terms.every(term => data.some(value => value.includes(term)));
}

type Period = { from: string; to: string };
export function invoiceKey(query: string) {
  const match = /^(?:FA\s*)?(POS|IPS|WEB)[\s-]*(\d{1,9})$/i.exec(query.trim());
  return match ? match[1].toUpperCase() + "-" + match[2] : "";
}

export function useOrderList(orders: Order[], linked: string, period: Period, query: string, setQuery: (s: string) => void,
  method: string, setMethod: (value: string) => void) {
  const [choice, setView] = useState<OrderView | null>(null);
  const requested = linked && orders.find(order => order.reference === linked);
  const view = choice ?? (method === "card" || (requested && !inView(requested, "active")) ? "all" : "active");
  const [sort, setSort] = useState("latest");
  const [selection, setSelection] = useState<string[]>([]);
  const terms = query.trim().split(/\s+/).map(normalized).filter(Boolean);
  const invoice = invoiceKey(query);
  const candidates = orders.filter(order => {
    if (method !== "all" && order.payment_method !== method) return false;
    if (period.from || period.to) {
      const day = belgradeDay(new Date(order.created_at));
      if ((period.from && day < period.from) || (period.to && day > period.to)) return false;
    }
    return invoice ? order.calculus_export?.document_number?.toUpperCase().startsWith("FA " + invoice + "-") : matches(order, terms);
  });
  const amount = (o: Order) => o.payable_total ?? o.total;
  const visible = candidates.filter(order => inView(order, view)).sort((a, b) => {
    if (sort === "high") return amount(b) - amount(a);
    if (sort === "low") return amount(a) - amount(b);
    const diff = Date.parse(b.created_at) - Date.parse(a.created_at);
    return sort === "latest" ? diff : -diff;
  });
  const selectable = visible.filter(canPrepare);
  const selected = selectable.filter(order => selection.includes(order.id));
  function changeView(next: OrderView) { setView(next); setSelection([]); }
  function reset(next: OrderView = "active") { changeView(next); setQuery(""); setMethod("all"); setSort("latest"); }
  return {
    view, query, period, method, sort, visible, selected, selectable, changeView, reset,
    count: (key: OrderView) => candidates.filter(order => inView(order, key)).length,
    setQuery: (s: string) => { setSelection([]); setQuery(s); },
    setMethod: (s: string) => { setSelection([]); if (s === "card") setView("all"); setMethod(s); },
    setSort, clear: () => setSelection([]),
    selectAll: (on: boolean) => setSelection(on ? selectable.slice(0, 50).map(o => o.id) : []),
    select: (id: string) => setSelection(selected.some(o => o.id === id)
      ? selected.filter(o => o.id !== id).map(o => o.id) : [...selected.map(o => o.id), id].slice(0, 50)),
  };
}

export default function OrderWorkspace({ list, advanced, extraCount, onReset, busy, refreshing,
  onRefresh, onStage, onSupply, print, count, page, onPage, onPeriod }: {
  onPeriod: (period: Period) => void;
  list: ReturnType<typeof useOrderList>;
  advanced: ReactNode;
  extraCount: number;
  onReset: () => void;
  busy: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onSupply: () => void;
  onStage: (stage: BatchStage, orders: Order[]) => void;
  print: ReactNode;
  count: number;
  page: number;
  onPage: (n: number) => void;
}) {
  const { selected, selectable, view, method, query, sort, period } = list;
  const ready = !selected.length && (view === "active" || view === "dispatch")
    ? selectable.filter(order => batchReady(order, "shipped")) : [];
  const allShown = ready.length === list.visible.length && !page && count <= 100 && !query &&
    !period.from && !period.to && method === "all" && !extraCount;
  const today = belgradeDay();
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const hasDates = !!(period.from || period.to);
  const showDate = (day: string) => day.split("-").reverse().join(".");
  const [datesOpen, setDatesOpen] = useState(false);
  const pages = Math.max(1, Math.ceil(count / 100));
  const [toolsOpen, showTools] = useState(false);
  return (
    <div className="orders-tools">
      <div className="orders-heading">
        <h2>Porudžbine</h2>
        <button type="button" className="orders-supply" disabled={busy || refreshing} onClick={onSupply}>
          <ClipboardList size={16} aria-hidden="true" /> Nabavka po dobavljačima
        </button>
        {ready.length > 1 && ready.length <= 50 &&
          <button type="button" className="orders-handoff-all" disabled={busy || refreshing}
            onClick={() => onStage("shipped", ready)}>
            <Truck size={17} aria-hidden="true" />
            {allShown ? "Sve predato kuriru" : "Predato kuriru · spremni"} ({ready.length})
          </button>}
        <button type="button" onClick={onRefresh} disabled={refreshing || busy}><RefreshCw size={15} className={refreshing ? "account-spin" : ""} /> Osveži</button>
      </div>
      {pages > 1 && <div className="orders-pages">
        <span>Pretraga i filteri važe za stranu {page + 1} od {pages} · ukupno {count}</span>
        <button type="button" disabled={!page || busy || refreshing} onClick={() => onPage(page - 1)}>Novije</button>
        <button type="button" disabled={page + 1 >= pages || busy || refreshing} onClick={() => onPage(page + 1)}>Starije</button>
      </div>}
      <div className="orders-views" role="group" aria-label="Prikaz porudžbina">
        {(Object.keys(views) as OrderView[]).map(key =>
          <button key={key} type="button" aria-pressed={key === view} onClick={() => list.changeView(key)}>
            {views[key]} <span>{list.count(key)}</span>
          </button>)}
      </div>
      <div className="orders-search">
        <div><Search size={17} aria-hidden />
          <input type="search" placeholder={method === "card" ? "Kupac, porudžbina ili ID iz banke" : "Kupac, telefon, artikal ili POS 1"} aria-label="Pretraži porudžbine"
            value={query} onChange={e => list.setQuery(e.target.value)} />
        </div>
        <button className="orders-calendar" type="button" aria-expanded={datesOpen} aria-controls="order-days"
          onClick={() => setDatesOpen(!datesOpen)}>
          {hasDates ? period.from === period.to ? showDate(period.from)
            : (period.from ? "Od " + showDate(period.from) : "") + (period.to ? " do " + showDate(period.to) : "")
            : "Datum porudžbine"} <ChevronDown size={14} />
        </button>
        <select aria-label="Način plaćanja" value={method} onChange={e => list.setMethod(e.target.value)}>
          <option value="all">Sva plaćanja</option><option value="cod">Pouzeće</option>
          <option value="ips_qr">IPS QR</option><option value="card">Kartica</option>
        </select>
        <select aria-label="Redosled porudžbina" value={sort} onChange={e => list.setSort(e.target.value)}>
          <option value="latest">Najnovije</option><option value="oldest">Najstarije</option>
          <option value="high">Najveći iznos</option><option value="low">Najmanji iznos</option>
        </select>
        {(hasDates || query || extraCount > 0 || method !== "all" || sort !== "latest" || view !== "active") &&
          <button type="button" onClick={onReset}><X size={14} />Poništi filtere</button>}
      </div>
      <div id="order-days" className="orders-days" hidden={!datesOpen}>
        {([["Danas", today], ["Juče", yesterday], ["Svi datumi", ""]]).map(([title, day]) =>
          <button key={title} type="button" aria-pressed={period.from === day && period.to === day}
            onClick={() => onPeriod({ from: day, to: day })}>{title}</button>)}
        <label>Od <input type="date" aria-label="Porudžbine od" min="2000-01-01" max={period.to || today}
          value={period.from} onChange={e => { if (e.target.validity.valid) onPeriod({ ...period, from: e.target.value }); }} /></label>
        <label>Do <input type="date" aria-label="Porudžbine do" min={period.from || "2000-01-01"} max={today}
          value={period.to} onChange={e => { if (e.target.validity.valid) onPeriod({ ...period, to: e.target.value }); }} /></label>
      </div>
      <details className="orders-extra">
        <summary><Filter size={15} /> Filteri, računi i izveštaji{extraCount > 0 && " (" + extraCount + ")"} <ChevronDown size={16} /></summary>
        <div>{advanced}</div>
      </details>
      <button type="button" className="orders-more" aria-expanded={toolsOpen || !!selected.length} aria-controls="orders-bulk"
        onClick={() => showTools(!toolsOpen)} disabled={!!selected.length}>Štampa i izbor <ChevronDown size={14} /></button>
      <div className="orders-bulk" id="orders-bulk" data-expanded={toolsOpen || !!selected.length}>
        <label><input type="checkbox" checked={!!selected.length && selected.length === Math.min(50, selectable.length)}
          disabled={!selectable.length || busy} onChange={e => list.selectAll(e.target.checked)} />
          {selected.length ? "Izabrano " + selected.length : selectable.length > 50 ? "Prvih 50 za pripremu" : "Izaberi za pripremu"}</label>
        {!!selected.length && <>
          <button type="button" onClick={list.clear} disabled={busy}>Poništi izbor</button>
          {(["packed", "shipped"] as const).map(stage => selected.every(o => batchReady(o, stage)) &&
            <button className="orders-batch-go" type="button" key={stage} disabled={busy || refreshing}
              onClick={() => onStage(stage, selected)}>{stage === "packed" ? "Spakovano" : "Predato kuriru"} ({selected.length})</button>)}
        </>}
        {print}
      </div>
      {!!selected.length && !selected.every(o => batchReady(o, "packed")) && !selected.every(o => batchReady(o, "shipped")) &&
        <small>Za zajedničku promenu izaberi samo porudžbine spremne za pakovanje ili samo one spremne za predaju kuriru.</small>}
    </div>
  );
}
