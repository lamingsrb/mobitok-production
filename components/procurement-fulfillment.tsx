"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import type { Order } from "./account-panel";
import { SUPPLIER_CATALOGS } from "@/lib/supplier-source-types";
import { Printer, X, ClipboardList, CheckCircle2, Copy, Download, ExternalLink, ArrowRight, RefreshCw, TriangleAlert } from "lucide-react";
import { belgradeDay } from "@/lib/post-express";
import { localUkmDraft } from "@/lib/fulfillment-drafts";
import "./procurement-fulfillment.css";

type Api = <T>(path: string, init?: RequestInit) => Promise<T>;
type Item = {
  id: string;
  product_id: string;
  name: string;
  quantity: number;
  received_quantity: number;
  supplier_sku: string | null;
  supplier_unit_cost: number | null;
  supplier_cost_currency: string | null;
  supplier_price_includes_vat: boolean | null;
  stock_confirmation_required?: boolean;
};
type Group = {
  id: string;
  supplier: string;
  supplier_label: string;
  version: number;
  status: string;
  created_at: string;
  order: { id: string; reference: string };
  items: Item[];
};
type ReceiptItem = {
  order_item_id: string;
  order_reference: string;
  name: string;
  quantity: number;
  supplier_sku: string;
  unit_cost_net: number | null;
  sale_price_gross: number;
  cost_override_reason: string;
};
type Receipt = {
  id: string;
  supplier: string;
  supplier_label: string;
  supplier_invoice_number: string;
  supplier_invoice_date: string | null;
  supplier_order_reference: string;
  received_on: string;
  note: string;
  version: number;
  calculus_state: string;
  calculus_document_id?: string | null;
  calculus_receipt_id?: string | null;
  calculus_document_number: string | null;
  calculus_receipt_number: string | null;
  calculus_error: string | null;
  can_edit: boolean;
  can_manual: boolean;
  can_retry: boolean;
  items: ReceiptItem[];
};
type ProcurementOverview = {
  purchase_groups: Group[];
  receipts: Receipt[];
  receipt_count: number;
  settings: { vat_percent?: number | null; receipts_enabled?: boolean };
};
type Mutation = (payload: Record<string, unknown>) => Promise<void>;

const endpoint = "/api/admin/fulfillment";
const stateLabels: Record<string, string> = {
  not_sent: "Čeka ručni unos u Calculus",
  queued: "Na čekanju",
  sending: "Prenos u toku",
  draft: "UKM nacrt",
  posted: "Magacinski proknjiženo",
  review_required: "Potrebna provera",
  manual: "Urađeno ručno",
};

function supplierName(supplier: string, label: string) {
  return supplier === "trig" ? "GSM 3G (3G — TriG)" : label;
}

function bySupplier<T extends { supplier: string }>(groups: T[]) {
  const result = new Map<string, T[]>();
  for (const group of groups) {
    const list = result.get(group.supplier) ?? [];
    list.push(group);
    result.set(group.supplier, list);
  }
  return [...result.values()];
}

const decimal = new Intl.NumberFormat("sr-Latn-RS", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (value: number | null, currency: string | null = "RSD") =>
  value === null || !currency ? "—" : decimal.format(value) + " " + currency;
const remaining = (item: Item) => Math.max(0, item.quantity - item.received_quantity);
const numberOrNull = (value: string) => value.trim() === "" ? null : Number(value);
const rounded = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const messageFrom = (error: unknown) => error instanceof Error ? error.message : "Radnja nije potvrđena. Proverite podatke i pokušajte ponovo.";

function csvCell(value: unknown) {
  const raw = String(value ?? "");
  const safe = /^[\s\uFEFF]*[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function downloadProcurementCsv(filename: string, rows: unknown[][]) {
  const blob = new Blob(
    ["\uFEFF" + rows.map((row) => row.map(csvCell).join(";")).join("\r\n")],
    { type: "text/csv;charset=utf-8" },
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CopyText({ label, value, disabled = false }: { label: string; value: string; disabled?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [fallback, setFallback] = useState(false);
  async function copy() {
    setCopied(false);
    setFallback(false);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setFallback(true);
    }
  }
  return <div className="procful-copy">
    <button type="button" className="button button-light" disabled={disabled || !value} onClick={() => void copy()}>
      <Copy size={16} /> {label}
    </button>
    {copied && <small role="status">Kopirano.</small>}
    {fallback && <label className="procful-field">Tekst za kopiranje
      <textarea readOnly value={value} rows={4} onFocus={(event) => event.currentTarget.select()} />
    </label>}
  </div>;
}

type PurchasePrice = {
  cost: number | null; currency: string | null; includesVat: boolean | null;
  quantity: number; references: Set<string>;
};
type SupplyGroup = Pick<Group, "supplier" | "supplier_label" | "order" | "items">;
type PurchaseLine = {
  orders: Map<string, number>;
  sku: string | null; names: Set<string>; quantity: number;
  confirmStock: boolean; prices: Map<string, PurchasePrice>;
};

function purchaseLines(groups: SupplyGroup[]): PurchaseLine[] {
  // One supplier per card. Keep different prices separate within the same SKU.
  const map = new Map<string, PurchaseLine>();
  for (const group of groups) {
    for (const item of group.items) {
      const quantity = remaining(item);
      if (!quantity) continue;
      const sku = item.supplier_sku?.trim() || null;
      const key = sku ? "sku:" + sku : "id:" + item.id;
      let line = map.get(key);
      if (!line) {
        line = { sku, orders: new Map(), names: new Set(), quantity: 0, confirmStock: false, prices: new Map() };
        map.set(key, line);
      }
      line.quantity += quantity;
      line.orders.set(group.order.reference, (line.orders.get(group.order.reference) ?? 0) + quantity);
      line.names.add(item.name);
      line.confirmStock ||= Boolean(item.stock_confirmation_required);
      const priceKey = JSON.stringify([item.supplier_unit_cost, item.supplier_cost_currency, item.supplier_price_includes_vat]);
      let price = line.prices.get(priceKey);
      if (!price) {
        price = { cost: item.supplier_unit_cost, currency: item.supplier_cost_currency,
          includesVat: item.supplier_price_includes_vat, quantity: 0, references: new Set() };
        line.prices.set(priceKey, price);
      }
      price.quantity += quantity;
      price.references.add(group.order.reference);
    }
  }
  return [...map.values()].sort((a, b) => (a.sku ?? "").localeCompare(b.sku ?? "", "sr-Latn-RS", { numeric: true }));
}

function purchasePrices(line: PurchasePrice, vat: number | null) {
  const value = line.cost;
  if (value === null || line.includesVat === null) return { net: null, gross: null };
  if (line.includesVat) return { net: vat === null ? null : rounded(value / (1 + vat / 100)), gross: value };
  return { net: value, gross: vat === null ? null : rounded(value * (1 + vat / 100)) };
}

const localDate = new Intl.DateTimeFormat("sr-Latn-RS", {
  timeZone: "Europe/Belgrade", day: "numeric", month: "numeric", year: "numeric",
});

function supplierList(lines: PurchaseLine[], supplier: string, cutoff: string) {
  const unsafeSku = lines.some((line) => !line.sku || /[\t\r\n]|^[=+\-@]/.test(line.sku));
  const skuText = unsafeSku ? "" : lines.map((line) => line.sku + "\t" + line.quantity).join("\n");
  function exportList() {
    downloadProcurementCsv("nabavka-" + supplier + "-" + cutoff + ".csv", [
      ["Šifra", "Količina", "Artikal"],
      ...lines.map((line) => [line.sku, line.quantity, [...line.names].join(" / ")]),
    ]);
  }
  return { unsafeSku, skuText, exportList };
}

// Package contents are a read-only snapshot. Never promote them to a purchase
// request: an item may already be ordered, packed or handed to a courier.
function packageContents(orders: Order[]): SupplyGroup[] {
  return orders.flatMap(order => {
    if (order.demo || order.status === "cancelled" ||
        ["cancelled", "returned"].includes(order.fulfillment?.stage ?? "")) return [];
    const items = (order.order_items ?? []).map((item, index) => ({
      ...item, supplier: item.supplier || "unassigned", id: order.id + ":" + index,
      received_quantity: 0, supplier_sku: item.supplier_sku ?? null,
      supplier_unit_cost: null, supplier_price_includes_vat: null, supplier_cost_currency: null,
    }));
    return bySupplier(items).map(rows => {
      const { supplier, supplier_label } = rows[0];
      return {
        supplier, supplier_label: supplier_label || SUPPLIER_CATALOGS.find(s => s.id === supplier)?.label || "Proveri dobavljača",
        order: { id: order.id, reference: order.reference }, items: rows,
      };
    });
  });
}

function supplySections(groups: SupplyGroup[]) {
  return bySupplier(groups).map(rows => {
    const lines = purchaseLines(rows);
    return {
      id: rows[0].supplier,
      name: supplierName(rows[0].supplier, rows[0].supplier_label),
      lines, units: lines.reduce((sum, line) => sum + line.quantity, 0),
    };
  }).filter(section => section.units > 0).sort((a, b) => a.name.localeCompare(b.name, "sr-Latn-RS"));
}

type Sections = ReturnType<typeof supplySections>;

function SupplyTotals({ sections }: { sections: Sections }) {
  const lines = sections.flatMap(section => section.lines);
  const orders = new Set(lines.flatMap(line => [...line.orders.keys()]));
  return <div className="supply-summary">
    <div>Porudžbine <strong>{orders.size}</strong></div>
    <div>Dobavljači <strong>{sections.length}</strong></div>
    <div>Različiti artikli <strong>{lines.length}</strong></div>
    <div>Ukupno komada <strong>{sections.reduce((sum, s) => sum + s.units, 0)}</strong></div>
  </div>;
}

function SupplyTable({ section, purchasing }: { section: Sections[number]; purchasing: boolean }) {
  const { id, name, lines, units } = section;
  const { skuText, exportList, unsafeSku } = supplierList(lines, id, belgradeDay());
  return <section className="supply-supplier" data-supplier={id} aria-label={name}>
    <header>
      <h3>{name} <span>{units} kom.</span></h3>
      {purchasing && <div className="supply-buttons">
        <CopyText key={skuText} label="Kopiraj šifre i količine" value={skuText} />
        <button type="button" onClick={exportList}><Download size={15} /> CSV za dobavljača</button>
      </div>}
    </header>
    {purchasing && unsafeSku && <p className="procful-warning">Proverite nepotpune šifre pre poručivanja. CSV sadrži sve stavke.</p>}
    <table aria-label={"Artikli · " + name}>
      <thead><tr><th>Šifra i artikal</th><th>Kom.</th><th>Porudžbine i količine</th></tr></thead>
      <tbody>{lines.map((line, index) =>
        <tr key={line.sku ?? index} data-sku={line.sku}>
          <td><strong>{line.sku || "Proveri šifru"}</strong><span>{[...line.names].join(" / ")}</span>
            {line.names.size > 1 && <small>Proverite različite nazive za ovu šifru.</small>}
            {purchasing && line.confirmStock && <small>Proverite dostupnost.</small>}
          </td>
          <td className="quantity">{line.quantity}</td>
          <td><div className="supply-refs">{[...line.orders].map(([reference, n]) =>
            <span className="supply-ref" key={reference}>{reference} × {n}</span>)}</div></td>
        </tr>)}</tbody>
    </table>
  </section>;
}

export function SupplyOverview({ orders, selection, api, onClose }: {
  orders: Order[]; selection: string[]; api: Api; onClose: () => void;
}) {
  const selected = selection.length > 0;
  const modal = useRef<HTMLDialogElement>(null);
  const [purchasing, setPurchasing] = useState(true);
  const [supplier, setSupplier] = useState("");
  const [pending, setPending] = useState<Group[] | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let cancelled = false;
    void api<ProcurementOverview>(endpoint + "?view=procurement").then(result => {
      if (!Array.isArray(result.purchase_groups)) throw new Error("Spisak nije dostupan. Osvežite pregled.");
      if (!cancelled) setPending(result.purchase_groups);
    }).catch(err => { if (!cancelled) setError(messageFrom(err)); });
    return () => { cancelled = true; };
  }, [api, revision]);

  const sections = useMemo(() => {
    // Keep the operator's scope even if an automatic refresh removes the last checked row.
    const chosen = new Set(selection);
    if (!purchasing) return supplySections(packageContents(
      selected ? orders.filter(order => chosen.has(order.id)) : orders,
    ));
    // Use the full procurement queue, not one page of sales. Only an explicit
    // checkbox selection restricts the purchases to specific customer orders.
    return supplySections((pending ?? []).filter(group => !selected || chosen.has(group.order.id)));
  }, [pending, purchasing, orders, selected, selection]);
  const displayed = supplier ? sections.filter(section => section.id === supplier) : sections;

  function switchMode(next: boolean) {
    setSupplier("");
    setPurchasing(next);
  }

  return createPortal(<dialog className="supply-dialog" ref={modal} onCancel={onClose} aria-labelledby="supply-title">
    <header className="supply-top">
      <h2 id="supply-title">Nabavka po dobavljačima</h2>
      <button type="button" aria-label="Zatvori pregled" onClick={onClose}><X size={20} /></button>
    </header>
    <div className="supply-body">
      <div className="supply-nav">
        <div role="group" aria-label="Vrsta spiska">
          <button type="button" aria-pressed={purchasing} onClick={() => switchMode(true)}>Za poručivanje</button>
          <button type="button" aria-pressed={!purchasing} onClick={() => switchMode(false)}>Sadržaj paketa</button>
        </div>
        {purchasing && <button type="button" disabled={!pending && !error}
          onClick={() => { setError(""); setPending(null); setRevision(v => v + 1); }}>
          <RefreshCw size={15} /> Osveži spisak
        </button>}
        {displayed.length > 0 && <button type="button" onClick={() => window.print()}><Printer size={15} /> Štampaj spisak</button>}
      </div>
      <p className="supply-context">{purchasing
        ? selected ? "Za poručivanje · samo neporučene stavke iz označenih porudžbina."
          : "Za poručivanje · sve otvorene nabavke sa svih strana, uključujući ranije dane. Za uži spisak označite porudžbine."
        : (selected ? "Sadržaj označenih paketa" : "Sadržaj paketa iz trenutnog prikaza i strane") +
          " · uključuje i već nabavljenu robu. Samo za proveru."}</p>
      {purchasing && !pending ? (error ? <p role="alert">{error}</p> : <p role="status">Pripremamo spisak…</p>) :
        supplier && !displayed.length ? <div className="supply-empty">
          <p>Nema više stavki za izabranog dobavljača.</p>
          <button type="button" onClick={() => setSupplier("")}>Svi dobavljači</button>
        </div> : !sections.length ? <div className="supply-empty">
          <p>{purchasing ? "Nema novih stavki za poručivanje." : "Nema paketa za prikaz."}</p>
          {purchasing && !!orders.length && <button type="button" onClick={() => switchMode(false)}>Pogledaj sadržaj paketa <ArrowRight size={16} /></button>}
        </div> : <>
          <SupplyTotals sections={displayed} />
          {(sections.length > 1 || !!supplier) && <div className="supply-filters" role="group" aria-label="Filtriraj dobavljače">
            <button type="button" aria-pressed={!supplier} onClick={() => setSupplier("")}>Svi dobavljači</button>
            {sections.map(s => <button type="button" key={s.id} aria-pressed={s.id === supplier}
              onClick={() => setSupplier(s.id)}>{s.name} · {s.units} kom.</button>)}
          </div>}
          {displayed.map(section => <SupplyTable key={section.id} section={section} purchasing={purchasing} />)}
        </>}
      {purchasing && <a className="supply-link" href="/admin?sekcija=nabavka&prikaz=porucivanje">
        Dnevni presek, nabavne cene i evidencija poručivanja <ArrowRight size={16} />
      </a>}
    </div>
  </dialog>, document.body);
}

function PurchaseCard({ groups, cutoff, vat, disabled, mutate }: {
  groups: Group[]; cutoff: string; vat: number | null; disabled: boolean; mutate: Mutation;
}) {
  const supplier = groups[0].supplier;
  const [included, setIncluded] = useState(() => new Set(groups.map(({ id }) => id)));
  const [reference, setReference] = useState("");
  const [error, setError] = useState("");
  const selected = groups.filter((group) => included.has(group.id));
  const lines = purchaseLines(selected);
  const { unsafeSku, skuText, exportList } = supplierList(lines, supplier, cutoff);
  const references = [...new Set(selected.map((group) => group.order.reference))];
  const allSelected = groups.length === selected.length;
  function toggle(id: string, checked: boolean) {
    const next = new Set(included);
    if (checked) next.add(id);
    else next.delete(id);
    setIncluded(next);
    setError("");
  }
  async function submit() {
    if (disabled || !selected.length || selected.length > 200) return;
    setError("");
    try {
      await mutate({ action: "ordered", supplier, groups: selected.map(({ id, version }) => ({ id, version })), reference: reference.trim() || undefined });
      setReference("");
      // Never silently select the orders that were just excluded.
      setIncluded(new Set());
    } catch (error) {
      setError(messageFrom(error));
    }
  }
  return <section className="procful-card" aria-label={"Za poručivanje · " + supplierName(supplier, groups[0].supplier_label)}>
    <div className="procful-card-head">
      <div><h4>{supplierName(supplier, groups[0].supplier_label)}</h4><small>Označeno {selected.length} od {groups.length} · {lines.reduce((sum, line) => sum + line.quantity, 0)} kom.</small></div>
      {supplier === "trig" && <a className="button button-light" href="https://gsm3g.com/" target="_blank" rel="noopener noreferrer">Otvori B2B portal <ExternalLink size={16} /></a>}
    </div>
    <div className="procful-selection">
      <label><input type="checkbox" checked={allSelected} disabled={disabled} onChange={(event) => setIncluded(new Set(event.target.checked ? groups.map(({ id }) => id) : []))} /> Označi sve</label>
      {groups.length > 200 && <button type="button" className="button button-light" disabled={disabled} onClick={() => setIncluded(new Set(groups.slice(0, 200).map(({ id }) => id)))}>Označi prvih 200</button>}
      {groups.map((group) => <label key={group.id}>
        <input type="checkbox" checked={included.has(group.id)} disabled={disabled}
          onChange={(event) => toggle(group.id, event.target.checked)} /> {group.order.reference}
        <small>{localDate.format(new Date(group.created_at))}</small>
      </label>)}
    </div>
    {lines.length ? <div className="procful-table">
      <table role="table" aria-label="Zbirni artikli">
        <thead role="rowgroup"><tr role="row"><th>Šifra i artikal</th><th>Kom.</th><th>Nabavna bez PDV-a / kom.</th><th>Nabavna sa PDV-om / kom.</th><th>Porudžbine</th></tr></thead>
        <tbody role="rowgroup">{lines.map((line, index) => {
          const prices = [...line.prices.values()];
          return <tr role="row" key={index}>
            <td><strong>{line.sku || "Šifra nije potvrđena"}</strong><small>{[...line.names].join(" / ")}</small>
              {line.confirmStock && <small className="procful-warning">Proverite dostupnost.</small>}
              {line.names.size > 1 && <small className="procful-warning">Proverite različite nazive za istu šifru.</small>}
              {prices.map((price, i) => price.includesVat === null && price.cost !== null &&
                <small key={i}>{price.quantity} × {money(price.cost, price.currency)} · PDV nepotvrđen</small>)}</td>
            <td data-label="Kom."><strong>{line.quantity}</strong></td>
            {(["net", "gross"] as const).map((kind) => <td key={kind} data-label={kind === "net" ? "Nabavna bez PDV-a / kom." : "Nabavna sa PDV-om / kom."}>
              <div>{prices.map((price, i) => <div key={i}>
                {prices.length > 1 && price.quantity + " × "}{money(purchasePrices(price, vat)[kind], price.currency)}
              </div>)}</div>
            </td>)}
            <td data-label="Porudžbine"><div>{prices.map((price, i) => <div key={i}>
              {prices.length > 1 && price.quantity + " kom. · "}{[...price.references].join(", ")}
            </div>)}</div></td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <p>Označite nabavke za zbirni spisak.</p>}
    {vat !== null && lines.length > 0 && <small className="procful-muted">Preračun je informativan prema podešenom PDV-u od {vat}%. Potvrdite cenu sa dobavljačem.</small>}
    {unsafeSku && <p className="procful-warning">Nedostaje šifra ili nije pogodna za kopiranje. Proverite CSV sa svim stavkama.</p>}
    <div className="procful-actions">
      <CopyText key={"sku:" + skuText} label="Kopiraj šifre i količine" value={skuText} disabled={disabled} />
      <button className="button button-light" type="button" disabled={disabled || !lines.length} onClick={exportList}>
        <Download size={16} /> CSV za dobavljača
      </button>
      <CopyText key={"ref:" + references.join(",")} label="Kopiraj napomenu" value={references.length ? "MOBITOK: " + references.join(", ") : ""} disabled={disabled} />
    </div>
    <details className="procful-optional">
      <summary>Evidentiraj poručivanje (opciono)</summary>
      {selected.length > 200 && <p className="procful-warning" role="alert">Možete evidentirati najviše 200 nabavki odjednom. Opozovite oznaku za deo nabavki i evidentirajte ih posebno.</p>}
      <div className="procful-order-form">
        <label className="procful-field">Broj porudžbenice kod dobavljača (opciono)
          <input value={reference} onChange={(event) => setReference(event.target.value)} maxLength={160} disabled={disabled} />
        </label>
        <button className="button button-dark" type="button" onClick={() => void submit()} disabled={disabled || !selected.length || selected.length > 200}>
          <CheckCircle2 size={16} /> Označi kao Poručeno ({selected.length})
        </button>
      </div>
      {error && <p role="alert" className="procful-warning">{error}</p>}
    </details>
  </section>;
}

function ReceiptHistoryEntry({ receipt, enabled, disabled, mutate }: {
  receipt: Receipt; enabled: boolean; disabled: boolean; mutate: Mutation;
}) {
  const draft = !enabled ? localUkmDraft(receipt) : null;
  const [edit, setEdit] = useState(false);
  const [manual, setManual] = useState(false);
  const [manualNote, setManualNote] = useState("");
  const [error, setError] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState(receipt.supplier_invoice_number ?? "");
  const [invoiceDate, setInvoiceDate] = useState(receipt.supplier_invoice_date ?? "");
  const [reference, setReference] = useState(receipt.supplier_order_reference ?? "");
  const [note, setNote] = useState(receipt.note ?? "");
  const [costs, setCosts] = useState(() => receipt.items.map((item) => ({
    net: item.unit_cost_net?.toFixed(2) ?? "", reason: item.cost_override_reason ?? "",
  })));
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const items = [];
    for (const [index, item] of receipt.items.entries()) {
      const cost = costs[index];
      const raw = numberOrNull(cost.net);
      const value = raw === null ? null : rounded(raw);
      if (value === item.unit_cost_net && cost.reason.trim() === item.cost_override_reason) continue;
      if (value !== null && (!Number.isFinite(value) || value < 0)) { setError("Unesite ispravnu nabavnu cenu."); return; }
      if ((value !== item.unit_cost_net || value === null) && cost.reason.trim().length < 3) { setError("Unesite razlog izmene nabavne cene."); return; }
      items.push({ orderItemId: item.order_item_id, unitCostNet: value, costOverrideReason: cost.reason.trim() });
    }
    if (items.length > 500) { setError("Moguće je dopuniti najviše 500 stavki u jednom prijemu."); return; }
    try {
      await mutate({ action: "edit_receipt", receiptId: receipt.id, version: receipt.version,
        invoiceNumber: invoiceNumber.trim(), invoiceDate: invoiceDate || null, orderReference: reference.trim(), note: note.trim(), items });
      setEdit(false);
    } catch (failure) { setError(messageFrom(failure)); }
  }
  async function mark(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (manualNote.trim().length < 3) { setError("Unesite napomenu o urađenom poslu u Calculusu."); return; }
    try {
      await mutate({ action: "manual", kind: "ukm", targetId: receipt.id, note: manualNote.trim() });
      setManual(false);
    } catch (failure) { setError(messageFrom(failure)); }
  }
  async function retry() {
    setError("");
    try { await mutate({ action: "retry", kind: "ukm", targetId: receipt.id }); }
    catch (failure) { setError(messageFrom(failure)); }
  }
  return <article className="procful-card">
    <div className="procful-card-head">
      <div><h4>{supplierName(receipt.supplier, receipt.supplier_label)}</h4>
        <small>{receipt.received_on} · {receipt.items.reduce((sum, item) => sum + item.quantity, 0)} kom. · Faktura {receipt.supplier_invoice_number || "čeka broj"}</small></div>
      <span className="procful-state">{stateLabels[receipt.calculus_state] ?? receipt.calculus_state}</span>
    </div>
    {receipt.calculus_document_number && <p>UKM {receipt.calculus_document_number}{receipt.calculus_receipt_number && " · " + receipt.calculus_receipt_number}</p>}
    {receipt.calculus_error && <p className="procful-warning">{receipt.calculus_error}</p>}
    {draft && <section className="procful-draft" data-testid="local-ukm-draft" aria-label="Lokalni nacrt UKM">
      <div>
        <h5>Lokalni nacrt UKM</h5>
        {draft.total && <strong>{draft.total}</strong>}
        <small>Samo u adminu. Pre unosa proverite šifre dobavljača i postojeće dokumente u Calculusu.</small>
        {draft.issue && <p className="procful-warning">{draft.issue}</p>}
      </div>
      <CopyText label="Kopiraj UKM nacrt" value={draft.clipboard} disabled={disabled || edit || manual || !draft.clipboard} />
    </section>}
    <details className="procful-history-items">
      <summary>Stavke i podaci o prijemu</summary>
      {receipt.supplier_invoice_date && <p>Datum fakture {receipt.supplier_invoice_date}</p>}
      {receipt.supplier_order_reference && <p>Porudžbenica {receipt.supplier_order_reference}</p>}
      {receipt.note && <p>{receipt.note}</p>}
      {receipt.items.map((item) => <div className="procful-history-item" key={item.order_item_id}>
        <strong>{item.supplier_sku || "—"} · {item.name}</strong>
        <small>{item.order_reference} · {item.quantity} kom. · Neto / kom. {money(item.unit_cost_net)}</small>
        <small>Prodajna sa PDV-om / kom. {money(item.sale_price_gross)}</small>
        {item.cost_override_reason && <small>{item.cost_override_reason}</small>}
      </div>)}
    </details>
    <div className="procful-actions">
      {receipt.can_edit && <button className="button button-light" type="button" disabled={disabled} onClick={() => { setEdit(!edit); setManual(false); setError(""); }}>Dopuni podatke</button>}
      {receipt.can_manual && <button className="button button-light" type="button" disabled={disabled} onClick={() => { setManual(!manual); setEdit(false); setError(""); }}>Urađeno ručno u Calculusu</button>}
      {receipt.can_retry && enabled && <button className="button button-light" type="button" disabled={disabled} onClick={() => void retry()}><RefreshCw size={16} /> Pokušaj ponovo</button>}
    </div>
    {edit && <form className="procful-grid" onSubmit={save}>
      <label className="procful-field">Broj fakture dobavljača<input maxLength={60} value={invoiceNumber} onChange={(event) => setInvoiceNumber(event.target.value)} disabled={disabled} /></label>
      <label className="procful-field">Datum fakture<input type="date" value={invoiceDate} onChange={(event) => setInvoiceDate(event.target.value)} disabled={disabled} /></label>
      <label className="procful-field">Broj porudžbenice<input maxLength={160} value={reference} onChange={(event) => setReference(event.target.value)} disabled={disabled} /></label>
      <label className="procful-field">Napomena<input maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} disabled={disabled} /></label>
      {receipt.items.map((item, index) => <fieldset key={item.order_item_id} className="procful-line" disabled={disabled}>
        <legend>{item.order_reference} · {item.supplier_sku || item.name}</legend>
        <label className="procful-field">Nabavna bez PDV-a / kom.
          <input type="number" min={0} step="0.01" value={costs[index].net} onChange={(event) => setCosts((previous) =>
            previous.map((cost, i) => i === index ? { ...cost, net: event.target.value } : cost))} /></label>
        <label className="procful-field">Razlog izmene cene
          <input maxLength={300} value={costs[index].reason} onChange={(event) => setCosts((previous) =>
            previous.map((cost, i) => i === index ? { ...cost, reason: event.target.value } : cost))} /></label>
      </fieldset>)}
      <button className="button button-dark" type="submit" disabled={disabled}>Sačuvaj podatke prijema</button>
    </form>}
    {manual && <form className="procful-order-form" onSubmit={mark}>
      <label className="procful-field">Napomena o ručno urađenom prijemu
        <textarea required minLength={3} maxLength={2000} rows={2} value={manualNote} onChange={(event) => setManualNote(event.target.value)} disabled={disabled} />
      </label><button className="button button-dark" type="submit" disabled={disabled}>Potvrdi ručni unos</button>
    </form>}
    {error && <p role="alert" className="procful-warning">{error}</p>}
  </article>;
}


export default function ProcurementFulfillment({ api, refreshVersion, onChanged, onBusyChange }: {
  api: Api; refreshVersion: number; onChanged: () => void; onBusyChange: (busy: boolean) => void;
}) {
  const [data, setData] = useState<ProcurementOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [message, setMessage] = useState("");
  const [through, setThrough] = useState<string | null>(null);
  const today = belgradeDay();
  const cutoff = through ?? today;
  const purchases = useMemo(() => bySupplier(
    (data?.purchase_groups ?? []).filter((group) => belgradeDay(new Date(group.created_at)) <= cutoff),
  ), [data, cutoff]);
  const generation = useRef(0);
  const mutationLock = useRef(false);
  const load = useCallback(async () => {
    const id = ++generation.current;
    setLoading(true);
    setLoadError("");
    try {
      const result = await api<ProcurementOverview>(endpoint + "?view=procurement");
      if (generation.current === id) setData(result);
    } catch (error) {
      if (generation.current === id) setLoadError(messageFrom(error));
    } finally {
      if (generation.current === id) setLoading(false);
    }
  }, [api]);
  useEffect(() => {
    void load();
    return () => { generation.current++; };
  }, [load, refreshVersion]);
  useEffect(() => {
    onBusyChange(saving);
    return () => onBusyChange(false);
  }, [saving, onBusyChange]);
  const disabled = saving || loading || Boolean(loadError);
  const mutate: Mutation = async (payload) => {
    if (disabled || mutationLock.current) throw new Error("Sačekajte da se završi prethodna radnja.");
    mutationLock.current = true;
    setSaving(true);
    setMessage("");
    try {
      await api(endpoint, { method: "POST", body: JSON.stringify(payload) });
      setMessage(payload.action === "ordered" ? "Poručivanje je evidentirano." : "Izmena je sačuvana.");
      await load();
      onChanged();
    } finally {
      mutationLock.current = false;
      setSaving(false);
    }
  };
  return <div className="procful">
    {loadError && <div className="proc-banner is-error" role="alert"><TriangleAlert size={18} /><p>{loadError}</p><button type="button" onClick={() => void load()}>Osveži podatke</button></div>}
    {message && <div className="proc-banner is-success" role="status"><CheckCircle2 size={18} /><p>{message}</p></div>}
    {loading && !data ? <p role="status">Pripremamo spisak…</p> : null}
    {data && <>
      <div className="procful-cutoff">
        <div>
          <h3><ClipboardList size={20} /> Dnevni presek</h3>
          <small>Uključuje i starije neporučene stavke. Datumi su po vremenu u Beogradu.</small>
        </div>
        <div>
          <label className="procful-field">Nabavke zaključno sa
            <input type="date" max={today} value={cutoff} disabled={disabled} onChange={(event) => setThrough(event.target.value)} />
          </label>
          <button type="button" className="button button-light" disabled={disabled || cutoff === today} onClick={() => setThrough(null)}>Do danas</button>
        </div>
      </div>
      <div className="procful-packing">
        <p>Oznake nabavke su opcione. Kada pripremite paket, u porudžbini izaberite „Spakovano“.</p>
        <a className="button button-light" href="/admin?sekcija=porudzbine">Otvori porudžbine <ArrowRight size={16} aria-hidden="true" /></a>
      </div>
      {!cutoff || cutoff > today ? <p role="alert">Izaberite današnji ili raniji datum.</p> : <>
        {!purchases.length && <p className="procful-empty">Nema otvorenih nabavki za poručivanje do izabranog datuma.</p>}
        {!!purchases.length && <div>
          <h4 className="supply-cutoff-title">Sve otvorene nabavke do izabranog datuma</h4>
          <SupplyTotals sections={supplySections(purchases.flat())} />
        </div>}
        {purchases.map((groups) => <PurchaseCard key={groups[0].supplier + cutoff} groups={groups} cutoff={cutoff}
          vat={data.settings.vat_percent ?? null} disabled={disabled} mutate={mutate} />)}
      </>}
      {data.receipts.length > 0 && <details className="procful-archive">
        <summary>Arhiva prijema i UKM ({data.receipt_count})</summary>
        <small className="procful-muted">Prikazano {data.receipts.length} od {data.receipt_count} prijema, najnoviji prvi.</small>
        {data.receipts.map((receipt) => <ReceiptHistoryEntry key={receipt.id + ":" + receipt.version} receipt={receipt}
          enabled={Boolean(data.settings.receipts_enabled)} disabled={disabled} mutate={mutate} />)}
      </details>}
    </>}
  </div>;
}
