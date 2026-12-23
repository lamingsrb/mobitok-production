"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ClipboardList, CheckCircle2, Copy, Download, ExternalLink, Package, RefreshCw, TriangleAlert } from "lucide-react";
import { belgradeDay } from "@/lib/post-express";
import { localUkmDraft } from "@/lib/fulfillment-drafts";
import "./procurement-fulfillment.css";

type Api = <T>(path: string, init?: RequestInit) => Promise<T>;
type FulfillmentView = "purchase" | "receipts";
type Item = {
  id: string;
  product_id: string;
  name: string;
  quantity: number;
  received_quantity: number;
  legacy_received_quantity?: number;
  unit_price: number;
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
  supplier_reference: string | null;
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
  receipt_groups: Group[];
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

function bySupplier(groups: Group[]) {
  const result = new Map<string, Group[]>();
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
const expectedNet = (item: Item) =>
  item.supplier_unit_cost !== null && item.supplier_cost_currency === "RSD" && item.supplier_price_includes_vat === false
    ? rounded(item.supplier_unit_cost) : null;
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
type PurchaseLine = {
  sku: string | null; names: Set<string>; quantity: number;
  confirmStock: boolean; prices: Map<string, PurchasePrice>;
};

function purchaseLines(groups: Group[]): PurchaseLine[] {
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
        line = { sku, names: new Set(), quantity: 0, confirmStock: false, prices: new Map() };
        map.set(key, line);
      }
      line.quantity += quantity;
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

type OrderedBatch = { label: string; ids: string[] };

function PurchaseCard({ groups, cutoff, vat, disabled, mutate, onOrdered }: {
  onOrdered: (batch: OrderedBatch) => void;
  groups: Group[]; cutoff: string; vat: number | null; disabled: boolean; mutate: Mutation;
}) {
  const supplier = groups[0].supplier;
  const [included, setIncluded] = useState(() => new Set(groups.map(({ id }) => id)));
  const [reference, setReference] = useState("");
  const [error, setError] = useState("");
  const selected = groups.filter((group) => included.has(group.id));
  const lines = purchaseLines(selected);
  const unsafeSku = lines.some((line) => !line.sku || /[\t\r\n]|^[=+\-@]/.test(line.sku));
  const skuText = unsafeSku ? "" : lines.map((line) => line.sku + "\t" + line.quantity).join("\n");
  const references = [...new Set(selected.map((group) => group.order.reference))];
  const allSelected = groups.length === selected.length;
  function toggle(id: string, checked: boolean) {
    const next = new Set(included);
    if (checked) next.add(id);
    else next.delete(id);
    setIncluded(next);
    setError("");
  }
  function exportList() {
    downloadProcurementCsv("nabavka-" + supplier + "-" + cutoff + ".csv", [
      ["Šifra", "Količina", "Artikal"],
      ...lines.map((line) => [line.sku, line.quantity, [...line.names].join(" / ")]),
    ]);
  }
  async function submit() {
    if (disabled || !selected.length || selected.length > 200) return;
    setError("");
    try {
      await mutate({ action: "ordered", supplier, groups: selected.map(({ id, version }) => ({ id, version })), reference: reference.trim() || undefined });
      setReference("");
      // Never silently select the orders that were just excluded.
      setIncluded(new Set());
      onOrdered({ label: supplierName(supplier, groups[0].supplier_label), ids: selected.map(({ id }) => id) });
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
  </section>;
}


type ReceiptLineInput = { group: Group; item: Item; quantity: string; net: string; reason: string };
type ReceiptForm = { supplier: string; groups: Group[] };

function ReceiptEditor({ form, disabled, mutate, onClose }: {
  form: ReceiptForm; disabled: boolean; mutate: Mutation; onClose: (refresh?: boolean) => void;
}) {
  const [lines, setLines] = useState<ReceiptLineInput[]>(() => form.groups.flatMap((group) =>
    group.items.filter((item) => remaining(item) > 0).map((item) => ({
      group, item, quantity: String(remaining(item)), net: expectedNet(item)?.toFixed(2) ?? "", reason: "",
    }))));
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [orderReference, setOrderReference] = useState(() => {
    const references = [...new Set(form.groups.map((group) => group.supplier_reference?.trim() || ""))];
    return references.length === 1 ? references[0] : "";
  });
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const requestId = useRef<string | null>(null);
  const [lockedPayload, setLockedPayload] = useState<Record<string, unknown> | null>(null);
  const editor = useRef<HTMLElement>(null);
  useEffect(() => { editor.current?.scrollIntoView({ block: "nearest" }); }, []);
  const quantity = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
  const selectedLinesCount = lines.filter((line) => Number(line.quantity) > 0).length;
  function update(id: string, patch: Partial<Pick<ReceiptLineInput, "quantity" | "net" | "reason">>) {
    setLines((previous) => previous.map((line) => line.item.id === id ? { ...line, ...patch } : line));
  }
  function needsReason(line: ReceiptLineInput) {
    const expected = expectedNet(line.item);
    const actual = numberOrNull(line.net);
    return expected === null || actual === null || rounded(actual) !== expected;
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setError("");
    if (lockedPayload) {
      try { await mutate(lockedPayload); onClose(); }
      catch (failure) { setError(messageFrom(failure)); }
      return;
    }
    const items = [];
    for (const line of lines) {
      const count = Number(line.quantity);
      if (!Number.isInteger(count) || count < 0 || count > remaining(line.item)) {
        setError("Unesite ispravnu količinu primljene robe za svaku stavku.");
        return;
      }
      if (!count) continue;
      const value = numberOrNull(line.net);
      if (value !== null && (!Number.isFinite(value) || value < 0 || value > 9999999999.99)) {
        setError("Nabavna cena mora biti nenegativan broj ili prazno polje.");
        return;
      }
      if (needsReason(line) && line.reason.trim().length < 3) {
        setError("Objasnite razlog za izmenjenu ili nepotvrđenu nabavnu cenu.");
        return;
      }
      items.push({ orderItemId: line.item.id, groupVersion: line.group.version, quantity: count,
        unitCostNet: value === null ? null : rounded(value), costOverrideReason: line.reason.trim() });
    }
    if (!items.length) {
      setError("Unesite količinu bar jedne primljene stavke.");
      return;
    }
    if (items.length > 500) {
      setError("Podelite prijem na najviše 500 stavki i unesite nulu za stavke koje ćete evidentirati u sledećem prijemu.");
      return;
    }
    // The same request is reused if a response is lost. Server-side idempotency and
    // group versions protect against a second receipt for the same quantity.
    requestId.current ??= crypto.randomUUID();
    const payload = { action: "receipt", requestId: requestId.current, supplier: form.supplier,
      invoiceNumber: invoiceNumber.trim(), invoiceDate: invoiceDate || null,
      orderReference: orderReference.trim(), note: note.trim(), items };
    setLockedPayload(payload);
    try {
      await mutate(payload);
      onClose();
    } catch (failure) {
      setError(messageFrom(failure));
    }
  }
  return <section ref={editor} className="procful-card procful-editor" aria-label="Evidentiraj prijem robe">
    <div className="procful-card-head">
      <div><h4>Prijem robe · {supplierName(form.supplier, form.groups[0].supplier_label)}</h4><small>Proverite količine. Za ono što još nije stiglo upišite 0.</small></div>
      <button className="button button-light" type="button" disabled={disabled} onClick={() => onClose(Boolean(lockedPayload))}>Zatvori</button>
    </div>
    <form onSubmit={submit}>
      {selectedLinesCount > 500 && !lockedPayload && <button className="button button-light" type="button" disabled={disabled} onClick={() => setLines((previous) => {
        let selected = 0;
        return previous.map((line) => Number(line.quantity) > 0 && ++selected > 500 ? { ...line, quantity: "0" } : line);
      })}>Zadrži prvih 500 označenih stavki</button>}
      <div className="procful-lines">
        {lines.map((line) => {
          const item = line.item;
          const label = line.group.order.reference + " · " + item.name + " (" + (item.supplier_sku || "bez šifre") + ")";
          return <fieldset key={item.id} className="procful-line" disabled={disabled || Boolean(lockedPayload)}>
            <legend>{line.group.order.reference}{line.group.supplier_reference && " · " + line.group.supplier_reference}</legend><strong>{item.name}</strong><code>{item.supplier_sku || "Šifra nije potvrđena"}</code>
            <small>Poručeno {item.quantity} · primljeno {item.received_quantity} · preostalo {remaining(item)}</small>
            <div className="procful-grid">
              <label className="procful-field">Količina primljene robe
                <input type="number" aria-label={"Primljeno " + label} min={0} max={remaining(item)} step={1}
                  value={line.quantity} required onChange={(event) => update(item.id, { quantity: event.target.value })} />
              </label>
              <label className="procful-field">Nabavna bez PDV-a / kom. (RSD)
                <input type="number" aria-label={"Nabavna cena " + label} min={0} step="0.01"
                  placeholder="Nepotvrđeno" value={line.net} onChange={(event) => update(item.id, { net: event.target.value })} />
              </label>
            </div>
            {Number(line.quantity) > 0 && needsReason(line) && <label className="procful-field">Razlog izmene ili nepotvrđene cene
              <input aria-label={"Razlog cene " + label} minLength={3} maxLength={300} required value={line.reason} onChange={(event) => update(item.id, { reason: event.target.value })} />
            </label>}
          </fieldset>;
        })}
      </div>
      <div className="procful-grid">
        <label className="procful-field">Broj fakture dobavljača (opciono)<input maxLength={60} value={invoiceNumber} onChange={(event) => setInvoiceNumber(event.target.value)} disabled={disabled || Boolean(lockedPayload)} /></label>
        <label className="procful-field">Datum fakture (opciono)<input type="date" value={invoiceDate} onChange={(event) => setInvoiceDate(event.target.value)} disabled={disabled || Boolean(lockedPayload)} /></label>
        <label className="procful-field">Broj porudžbenice (opciono)<input maxLength={160} value={orderReference} onChange={(event) => setOrderReference(event.target.value)} disabled={disabled || Boolean(lockedPayload)} /></label>
        <label className="procful-field">Napomena (opciono)<input maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} disabled={disabled || Boolean(lockedPayload)} /></label>
      </div>
      {selectedLinesCount > 500 && <p className="procful-warning" role="alert">Podelite prijem na najviše 500 stavki. Unesite nulu za stavke koje ćete evidentirati u sledećem prijemu.</p>}
      <button className="button button-dark" type="submit" disabled={disabled || quantity <= 0 || selectedLinesCount > 500}><Package size={17} /> Potvrdi prijem ({quantity} kom.)</button>
      {error && <p role="alert" className="procful-warning">{error}</p>}
      {error && lockedPayload && <small>Za bezbedan ponovni pokušaj isti podaci su sačuvani. Zatvorite obrazac da osvežite evidenciju i unesete novi prijem.</small>}
    </form>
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


export default function ProcurementFulfillment({ api, view, refreshVersion, focusGroupIds, onFocusHandled, onOpenReceipts, onChanged, onBusyChange }: {
  api: Api; view: FulfillmentView; refreshVersion: number; focusGroupIds: string[];
  onOpenReceipts: (ids: string[]) => void;
  onFocusHandled: () => void; onChanged: () => void; onBusyChange: (busy: boolean) => void;
}) {
  const [data, setData] = useState<ProcurementOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [receiptForm, setReceiptForm] = useState<ReceiptForm | null>(null);
  const [message, setMessage] = useState("");
  const [through, setThrough] = useState<string | null>(null);
  const [lastOrder, setLastOrder] = useState<OrderedBatch | null>(null);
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
  useEffect(() => {
    if (!data || loading || loadError || view !== "receipts" || !focusGroupIds.length) return;
    const wanted = new Set(focusGroupIds);
    const groups = data.receipt_groups.filter(({ id }) => wanted.has(id));
    if (groups.length === wanted.size && groups.every((group) => group.supplier === groups[0].supplier)) {
      setReceiptForm({ supplier: groups[0].supplier, groups });
    } else {
      setMessage("Spisak robe za prijem se promenio. Proverite preostale stavke.");
    }
    onFocusHandled();
  }, [data, loading, loadError, view, focusGroupIds, onFocusHandled]);
  const disabled = saving || loading || Boolean(loadError);
  const mutate: Mutation = async (payload) => {
    if (disabled || mutationLock.current) throw new Error("Sačekajte da se završi prethodna radnja.");
    mutationLock.current = true;
    setSaving(true);
    setLastOrder(null);
    setMessage("");
    try {
      await api(endpoint, { method: "POST", body: JSON.stringify(payload) });
      if (payload.action !== "ordered") setMessage(payload.action === "receipt" ? "Prijem robe je evidentiran." : "Izmena je sačuvana.");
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
    {data && view === "purchase" && <>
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
      {lastOrder && <div className="proc-banner is-success procful-ordered" role="status">
        <p><strong>{lastOrder.label}</strong> · Poručeno ({lastOrder.ids.length}). Kada roba stigne, možete odmah na prijem.</p>
        {!receiptForm && <button type="button" disabled={disabled} onClick={() => {
          onOpenReceipts(lastOrder.ids);
          setLastOrder(null);
        }}>Otvori prijem za ove stavke</button>}
      </div>}
      {!cutoff || cutoff > today ? <p role="alert">Izaberite današnji ili raniji datum.</p> : <>
        {purchases.length > 0 ? <p>Poručite kod dobavljača, pa označite „Poručeno“. Pregledano i Poslato su opcioni koraci.</p>
          : <p className="procful-empty">Nema otvorenih nabavki za poručivanje do izabranog datuma.</p>}
        {purchases.map((groups) => <PurchaseCard key={groups[0].supplier + cutoff} groups={groups} cutoff={cutoff}
          vat={data.settings.vat_percent ?? null} disabled={disabled} mutate={mutate} onOrdered={setLastOrder} />)}
      </>}
    </>}
    {data && view === "receipts" && <>
      <h3><Package size={20} /> Prijem robe</h3>
      {!receiptForm && <p>Prijem možete evidentirati odmah nakon poručivanja, čim roba stigne.</p>}
      {receiptForm && <ReceiptEditor key={receiptForm.groups.map(({ id }) => id).join(",")} form={receiptForm} disabled={disabled} mutate={mutate} onClose={(refresh) => { setReceiptForm(null); if (refresh) void load(); }} />}
      {!receiptForm && bySupplier(data.receipt_groups).map((groups) => <section className="procful-card" key={groups[0].supplier} aria-label={"Roba za prijem · " + supplierName(groups[0].supplier, groups[0].supplier_label)}>
        <div className="procful-card-head"><div><h4>{supplierName(groups[0].supplier, groups[0].supplier_label)}</h4>
          <small>Nabavke ({groups.length}) · {groups.flatMap(({ items }) => items).reduce((sum, item) => sum + remaining(item), 0)} kom. za prijem</small></div>
          <button className="button button-light" type="button" disabled={disabled} onClick={() => setReceiptForm({ supplier: groups[0].supplier, groups })}>{groups.length > 1 ? "Prijem za sve" : "Evidentiraj prijem"}</button>
        </div>
        <div className="procful-receipt-groups">{groups.map((group) => <div key={group.id}><span>{group.order.reference}{group.supplier_reference && " · " + group.supplier_reference} · {group.items.reduce((sum, item) => sum + remaining(item), 0)} kom.</span>
          {groups.length > 1 && <button className="button button-light" type="button" disabled={disabled} onClick={() => setReceiptForm({ supplier: group.supplier, groups: [group] })}>Prijem za {group.order.reference}</button>}</div>)}</div>
      </section>)}
      {data.receipt_groups.length === 0 && <p className="procful-empty">Nema robe koja čeka prijem.</p>}
      <h3>Evidencija prijema</h3>
      <small className="procful-muted">Prikazano {data.receipts.length} od {data.receipt_count} prijema, najnoviji prvi.</small>
      {data.receipts.map((receipt) => <ReceiptHistoryEntry key={receipt.id + ":" + receipt.version} receipt={receipt}
        enabled={Boolean(data.settings.receipts_enabled)} disabled={disabled} mutate={mutate} />)}
      {!data.receipts.length && <p className="procful-empty">Još nema evidentiranih prijema.</p>}
    </>}
  </div>;
}
