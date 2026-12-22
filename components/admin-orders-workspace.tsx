"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, Filter, RefreshCw, Search, X } from "lucide-react";
import type { Order } from "./account-panel";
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
    (stage === "fiscalized" || stage === "label_created");
  return view === "active";
}
export const canPrepare = (order: Order) => inView(order, "active") && paymentInstruction(order).tone !== "hold";
export function batchReady(order: Order, stage: BatchStage) {
  const f = order.fulfillment;
  if (!f || order.demo || !canPrepare(order)) return false;
  return stage === "packed" ? f.stage === "ready_to_pack" && f.canPack :
    f.stage === "label_created" && Boolean(f.shipment_number && f.canShip);
}

export type OrderShortcut = { label: string; to: "details" | "post" | "payment" | "stage" | "shipping"; warning?: boolean };
export function shortcut(order: Order): OrderShortcut {
  const f = order.fulfillment;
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
    if (status && ["queued", "preparing", "submitting"].includes(status)) return { label: "Pošta · obrada", to: "post" };
    if (status === "failed") return { label: "Post Express · greška", to: "post", warning: true };
    return { label: status === "saved" ? "Otvori adresnicu" : "Post Express", to: "post" };
  }
  if (f?.stage === "label_created") return { label: "Predaja kuriru", to: "stage" };
  if (f?.stage === "fiscalized") return { label: "Isporuka", to: "shipping" };
  if (f?.stage === "ready_to_pack") return { label: "Pakovanje", to: "stage" };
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
    ...(order.order_items?.flatMap(i => [i.name, i.supplier_sku, i.supplier_label]) ?? [])]
    .filter(Boolean).map(value => normalized(String(value)));
  return terms.every(term => data.some(value => value.includes(term)));
}

export function useOrderList(orders: Order[], linked: string) {
  const [choice, setView] = useState<OrderView | null>(null);
  const requested = linked && orders.find(order => order.reference === linked);
  const view = choice ?? (requested && !inView(requested, "active") ? "all" : "active");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("latest");
  const [method, setMethod] = useState("all");
  const [selection, setSelection] = useState<string[]>([]);
  const terms = query.trim().split(/\s+/).map(normalized).filter(Boolean);
  const candidates = orders.filter(order => (method === "all" || order.payment_method === method) && matches(order, terms));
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
    view, query, method, sort, visible, selected, selectable, changeView, reset,
    count: (key: OrderView) => candidates.filter(order => inView(order, key)).length,
    setQuery: (s: string) => { setSelection([]); setQuery(s); },
    setMethod: (s: string) => { setSelection([]); setMethod(s); },
    setSort, clear: () => setSelection([]),
    selectAll: (on: boolean) => setSelection(on ? selectable.slice(0, 50).map(o => o.id) : []),
    select: (id: string) => setSelection(selected.some(o => o.id === id)
      ? selected.filter(o => o.id !== id).map(o => o.id) : [...selected.map(o => o.id), id].slice(0, 50)),
  };
}

export default function OrderWorkspace({ list, advanced, extraCount, onReset, busy, refreshing,
  onRefresh, onStage, print, count, page, onPage }: {
  list: ReturnType<typeof useOrderList>;
  advanced: ReactNode;
  extraCount: number;
  onReset: () => void;
  busy: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onStage: (stage: BatchStage, orders: Order[]) => void;
  print: ReactNode;
  count: number;
  page: number;
  onPage: (n: number) => void;
}) {
  const { selected, selectable, view, method, query, sort } = list;
  const pages = Math.max(1, Math.ceil(count / 100));
  const [toolsOpen, showTools] = useState(false);
  return (
    <div className="orders-tools">
      <div className="orders-heading">
        <h2>Porudžbine</h2>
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
          <input type="search" placeholder="Broj, kupac, telefon ili artikal" aria-label="Pretraži porudžbine"
            value={query} onChange={e => list.setQuery(e.target.value)} />
        </div>
        <select aria-label="Način plaćanja" value={method} onChange={e => list.setMethod(e.target.value)}>
          <option value="all">Sva plaćanja</option><option value="cod">Pouzeće</option>
          <option value="ips_qr">IPS QR</option><option value="card">Kartica</option>
        </select>
        <select aria-label="Redosled porudžbina" value={sort} onChange={e => list.setSort(e.target.value)}>
          <option value="latest">Najnovije</option><option value="oldest">Najstarije</option>
          <option value="high">Najveći iznos</option><option value="low">Najmanji iznos</option>
        </select>
        {(query || extraCount > 0 || method !== "all" || sort !== "latest" || view !== "active") &&
          <button type="button" onClick={onReset}><X size={14} />Poništi filtere</button>}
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
            <button className="orders-batch-go" type="button" key={stage} disabled={busy}
              onClick={() => onStage(stage, selected)}>{stage === "packed" ? "Spakovano" : "Predato kuriru"} ({selected.length})</button>)}
        </>}
        {print}
      </div>
      {!!selected.length && !selected.every(o => batchReady(o, "packed")) && !selected.every(o => batchReady(o, "shipped")) &&
        <small>Za zajedničku promenu izaberi samo porudžbine spremne za pakovanje ili samo one sa adresnicom spremne za predaju.</small>}
    </div>
  );
}
