"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight, Check, ChevronLeft, ChevronRight, Copy, CreditCard,
  Landmark, Package, QrCode, RefreshCw, Search, ShieldCheck, X,
} from "lucide-react";
import type { Transaction, TransactionList as Result } from "@/lib/transaction-types";
import { orderDateTime } from "./order-print";
import "./admin-transactions.css";

type Api = <T,>(path: string, init?: RequestInit, timeoutMs?: number) => Promise<T>;
type Props = { api: Api; initialReference: string; onChanged: () => void };
type Operation = Transaction["actions"][number];
type BankRequest = NonNullable<Transaction["request"]>;
type Inspection = { state: "authorized" | "paid" | "refunded" | "voided"; occurredAt: string; amountMinor: number };
type Outcome = { state: BankRequest["state"]; message: string };

const endpoint = "/api/admin/transactions";
const pageSize = 25;
const counters = {
  attention: "Za proveru", pending: "Na čekanju", authorized: "Rezervisano",
  paid: "Naplaćeno", refunded: "Vraćeno",
};
const methods = { card: "Kartica", ips_qr: "IPS QR", cod: "Pouzećem" };
const methodIcons = { card: CreditCard, ips_qr: QrCode, cod: Package };
const labels: Record<string, string> = {
  ...counters, unpaid: "Nije naplaćeno", cancelled: "Otkazano", failed: "Neuspešno",
  expired: "Istekao rok", voided: "Rezervacija oslobođena", review_required: "Za proveru", declined: "Odbijeno",
  refund_pending: "Povraćaj u obradi", processing: "Zahtev u obradi", uncertain: "Nepoznat ishod",
};
const orderLabels: Record<string, string> = {
  received: "Primljena", reviewing: "U obradi", completed: "Završena", cancelled: "Otkazana",
};
const operations = {
  captured: { submit: "Potvrdi naplatu", button: "Potvrdi naplatu", noun: "Naplata", confirm: "Pošiljka je predata kuriru. Potvrđujem naplatu" },
  voided: { submit: "Potvrdi oslobađanje", button: "Oslobodi rezervaciju", noun: "Oslobađanje rezervacije", confirm: "Potvrđujem oslobađanje rezervacije" },
  refunded: { submit: "Potvrdi povraćaj", button: "Vrati novac", noun: "Povraćaj novca", confirm: "Potvrđujem povraćaj celog iznosa" },
};
const money = new Intl.NumberFormat("sr-Latn-RS", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function amount(value: number | null) {
  return value !== null && Number.isSafeInteger(value) ? money.format(value / 100) + " RSD" : "Iznos nije dostupan";
}

function inProgress(tx: Transaction) {
  return tx.request?.state === "processing" || tx.request?.state === "uncertain";
}

function transactionState(tx: Transaction) {
  if (inProgress(tx)) return tx.request!.state;
  if (tx.method === "card" && tx.status === "cancelled" &&
      tx.request?.state === "confirmed" && tx.request.operation === "voided") return "voided";
  return tx.status;
}

function Status({ tx, conflict }: { tx: Transaction; conflict?: boolean }) {
  const status = conflict ? "review_required" : transactionState(tx);
  return <span className="tx-badge" data-status={status}>{labels[status] || labels.review_required}</span>;
}

function cardExplanation(tx: Transaction, state: string) {
  const cancelled = tx.orderStatus === "cancelled";
  const canCancel = !cancelled && !tx.shippedAt && ["received", "reviewing"].includes(tx.orderStatus);
  switch (state) {
    case "voided":
      return ["Nije bilo naplate", "Banka je oslobodila iznos koji je privremeno izdvojila na kartici. Nema dodatnog povraćaja. Kupac može da proveri raspoloživo stanje kod svoje banke.",
        canCancel ? "Ako kupac odustaje, otvori porudžbinu i otkaži je." : "Nema daljih radnji u vezi sa plaćanjem."];
    case "refunded":
      return ["Povraćaj je potvrđen", "Ceo iznos je vraćen na karticu. Kada će kupac videti knjiženje zavisi od njegove banke.",
        canCancel ? "Proveri da li treba otkazati i porudžbinu." : "Nema potrebe za ponovnim povraćajem."];
    case "paid":
    case "refund_pending":
      return ["Kartica je terećena", "Ako kupac odustane, izaberi „Vrati novac“ za povraćaj celog iznosa na istu karticu.",
        "Povraćaj sam po sebi ne menja status porudžbine."];
    case "authorized":
      return [cancelled ? "Rezervacija za otkazanu porudžbinu" : "Rezervisano na kartici",
        "Novac je privremeno izdvojen na kartici. MOBITOK ga još nije naplatio.",
        cancelled ? "Ne šalji robu. Oslobodi rezervaciju bez naplate." :
          tx.shippedAt ? "Ako je paket predat kuriru, potvrdi naplatu." :
          "Za naplatu prvo evidentiraj predaju kuriru. Ako kupac odustane, oslobodi rezervaciju pa otkaži porudžbinu."];
    default:
      return null;
  }
}

function bankTime(value: string) {
  return new Date(value).toLocaleString("sr-Latn-RS", {
    timeZone: "Europe/Belgrade", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

function Method({ tx }: { tx: Transaction }) {
  const Icon = methodIcons[tx.method];
  return <span className="tx-method"><Icon size={16} aria-hidden /> {methods[tx.method]}</span>;
}

function listUrl(query: string, method = "all", status = "all", page = 0) {
  return endpoint + "?" + new URLSearchParams({ method, status, query: query.trim(), page: String(page) });
}

export default function AdminTransactions({ api, initialReference, onChanged }: Props) {
  const [query, setQuery] = useState(initialReference);
  const [method, setMethod] = useState("all");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Result>();
  const [updatedAt, setUpdatedAt] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Transaction>();
  const linked = useRef(initialReference);
  const list = useRef<HTMLDivElement>(null);
  const location = listUrl(query, method, status, page);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setError("");
    const timer = window.setTimeout(async () => {
      try {
        const next = await api<Result>(location, { signal });
        if (signal.aborted) return;
        if (!Array.isArray(next.rows) || !next.summary) throw new Error("Pregled nije dostupan. Osveži podatke.");
        if (page && page * pageSize >= next.total) {
          setPage(Math.max(0, Math.ceil(next.total / pageSize) - 1));
          return;
        }
        setResult(next);
        setUpdatedAt(new Date().toLocaleTimeString("sr-Latn-RS", { hour: "2-digit", minute: "2-digit" }));
        if (linked.current) {
          setSelected(next.rows.find(tx => tx.reference === linked.current));
          linked.current = "";
        }
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : "Pregled nije dostupan.");
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    }, query && !linked.current ? 280 : 0);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [api, location, query, page, revision]);

  useEffect(() => {
    if (selected || busy || error || !result?.rows.some(tx => tx.request?.state === "processing")) return;
    const timer = window.setTimeout(refresh, 6000);
    return () => window.clearTimeout(timer);
  }, [result, selected, busy, error, refresh]);

  function changePage(value: number) {
    setPage(value);
    list.current?.scrollIntoView({ block: "start" });
    list.current?.focus({ preventScroll: true });
  }

  function reset() {
    linked.current = "";
    setQuery(""); setMethod("all"); setStatus("all"); setPage(0);
  }

  return <section className="tx-center" aria-labelledby="tx-title">
    <div className="tx-head">
      <div><h2 id="tx-title">Transakcije</h2>
        <small role="status">{busy ? "Učitavam…" : error ? "Osvežavanje nije uspelo" : "Osveženo u " + updatedAt}</small>
      </div>
      <button type="button" className="tx-button" onClick={refresh} disabled={busy}><RefreshCw size={16} aria-hidden /> Osveži</button>
    </div>
    <div className="tx-counters">
      {(Object.keys(counters) as (keyof typeof counters)[]).map(key =>
        <button type="button" key={key} data-status={key} aria-pressed={status === key}
          onClick={() => { setStatus(status === key ? "all" : key); setPage(0); }}>
          <span>{counters[key]}</span><strong>{error ? "—" : result?.summary[key] ?? "—"}</strong>
        </button>)}
    </div>
    <div className="tx-filters">
      <label className="tx-search"><Search size={18} aria-hidden />
        <input type="search" aria-label="Pretraži transakcije" placeholder="Porudžbina, kupac ili ID banke" maxLength={100}
          value={query} onChange={event => { linked.current = ""; setQuery(event.target.value); setPage(0); }} />
      </label>
      <select aria-label="Način plaćanja" value={method} onChange={event => { setMethod(event.target.value); setPage(0); }}>
        <option value="all">Sva plaćanja</option>
        {Object.entries(methods).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
      <select aria-label="Status transakcije" value={status} onChange={event => { setStatus(event.target.value); setPage(0); }}>
        <option value="all">Svi statusi</option>
        {Object.entries(counters).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        <option value="closed">Zatvoreno</option>
      </select>
    </div>
    <div className="tx-list" aria-busy={busy} tabIndex={-1} ref={list}>
      <div className="tx-count">
        <strong>{result && !error && (result.total ? (page * pageSize + 1) + "–" + (page * pageSize + result.rows.length) + " od " + result.total : "Nema rezultata")}</strong>
        {(query || method !== "all" || status !== "all") && <button type="button" onClick={reset}>Ukloni filtere <X size={15} aria-hidden /></button>}
      </div>
      {error ? <p className="tx-callout" role="alert">{error}</p> : result && <>
        {!result.total && <p className="tx-empty">Nema transakcija za izabrane uslove.</p>}
        {result.rows.map(tx => <button type="button" className="tx-row" key={tx.orderId} onClick={() => setSelected(tx)}
          disabled={busy} aria-haspopup="dialog">
          <span className="tx-identity"><strong>{tx.reference}</strong><small>{tx.customer}</small></span>
          <span className="tx-time">{orderDateTime(tx.createdAt)}</span>
          <Method tx={tx} />
          <span className="tx-state"><Status tx={tx} />
            {tx.method === "card" && <small>{transactionState(tx) === "voided" ? "Bez naplate" :
              inProgress(tx) ? "Prati zahtev" : tx.actions.includes("refunded") ? "Povraćaj na karticu" :
              tx.actions.includes("voided") ? "Oslobađanje rezervacije" : tx.actions.includes("captured") ? "Naplata" : "Detalji kartice"}</small>}
          </span>
          <strong className="tx-amount">{amount(tx.amountMinor)}</strong><ChevronRight size={17} aria-hidden />
        </button>)}
        {result.total > pageSize && <nav className="tx-pagination" aria-label="Stranice transakcija">
          <button type="button" className="tx-button" disabled={!page || busy} onClick={() => changePage(page - 1)}>
            <ChevronLeft size={16} aria-hidden /> Prethodna
          </button>
          <span>{page + 1} / {Math.ceil(result.total / pageSize)}</span>
          <button type="button" className="tx-button" disabled={(page + 1) * pageSize >= result.total || busy} onClick={() => changePage(page + 1)}>
            Sledeća <ChevronRight size={16} aria-hidden />
          </button>
        </nav>}
      </>}
    </div>
    {selected && <TransactionDetails key={selected.orderId} initial={selected} api={api}
      onClose={() => { setSelected(undefined); refresh(); }} onChanged={onChanged} />}
  </section>;
}

function TransactionDetails({ initial, api, onClose, onChanged }: {
  initial: Transaction; api: Api; onClose: () => void; onChanged: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [tx, setTx] = useState(initial);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copy, setCopy] = useState("");
  const [inspected, setInspected] = useState<Inspection>();
  const [verifiedAt, setVerifiedAt] = useState(0);
  const [stale, setStale] = useState(false);
  const [inspectionError, setInspectionError] = useState("");
  const [operation, setOperation] = useState<Operation>();
  const [confirmed, setConfirmed] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const [checkedAt, setCheckedAt] = useState(0);
  const locked = useRef(false);
  const previousRequestId = useRef<string | undefined>(undefined);
  const pending = inProgress(tx);
  const request = tx.request;
  const canResolve = request && (request.state === "uncertain" ||
    (request.state === "processing" && checkedAt - Date.parse(request.at) >= 120_000));
  const orderUrl = "/admin?sekcija=porudzbine&porudzbina=" + encodeURIComponent(tx.reference) + "&iz=transakcija";
  const isCard = tx.method === "card";
  const id = tx.bankOrderId || tx.transferReference;
  const busy = loading || checking || saving;

  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const inspect = useCallback(async (row: Transaction, signal?: AbortSignal) => {
    setChecking(true);
    setInspected(undefined);
    setOperation(undefined);
    setConfirmed(false);
    setInspectionError("");
    setStale(false);
    try {
      const result = await api<Inspection>(endpoint, {
        method: "POST", signal, body: JSON.stringify({ orderId: row.orderId, action: "inspect" }),
      }, 35_000);
      if (signal?.aborted) return;
      if (!["authorized", "paid", "refunded", "voided"].includes(result.state) ||
          !Number.isSafeInteger(result.amountMinor) || !Number.isFinite(Date.parse(result.occurredAt))) {
        throw new Error("Banka nije potvrdila stanje. Proveri nalog na portalu banke.");
      }
      setInspected(result);
      setVerifiedAt(Date.now());
    } catch (err) {
      if (!signal?.aborted) setInspectionError(err instanceof Error ? err.message : "Provera nije uspela. Otvori portal banke.");
    } finally {
      if (!signal?.aborted) setChecking(false);
    }
  }, [api]);

  const reload = useCallback(async (signal?: AbortSignal, checkBank = false) => {
    setLoading(true);
    setInspected(undefined);
    setInspectionError("");
    setStale(false);
    setOperation(undefined);
    setConfirmed(false);
    try {
      const data = await api<Result>(listUrl(initial.reference), { signal });
      if (signal?.aborted) return;
      const row = data.rows.find(item => item.orderId === initial.orderId);
      if (!row) throw new Error("Transakcija nije pronađena. Proveri porudžbinu.");
      setError("");
      setTx(row);
      setCheckedAt(Date.now());
      // This is a status inquiry only. A queued command is already being verified by the worker.
      if (checkBank && row.method === "card" && row.bankOrderId && !inProgress(row)) await inspect(row, signal);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "Status nije osvežen.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [api, initial, inspect]);

  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal, true);
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    if (request?.state !== "processing" || busy) return;
    const timer = window.setTimeout(() => void reload(), canResolve ? 20_000 : 5000);
    return () => window.clearTimeout(timer);
  }, [request, busy, canResolve, reload]);

  useEffect(() => {
    if (!inspected) return;
    const timer = window.setTimeout(() => {
      setStale(true);
      setOperation(undefined);
      setConfirmed(false);
    }, 90_000);
    return () => window.clearTimeout(timer);
  }, [inspected]);

  async function submit(body: Record<string, unknown>) {
    if (busy || locked.current || error) return;
    locked.current = true;
    previousRequestId.current = body.requestId ? undefined : request?.id;
    setSaving(true);
    setInspected(undefined);
    setOperation(undefined);
    setConfirmed(false);
    try {
      const result = await api<Outcome>(endpoint, {
        method: "POST", body: JSON.stringify({ orderId: tx.orderId, ...body, confirmed: true }),
      }, 45_000);
      if (!["processing", "uncertain", "declined", "confirmed"].includes(result.state) || !result.message)
        throw new Error();
      setOutcome(result);
    } catch (err) {
      const knownFailure = err instanceof Error && "status" in err && typeof err.status === "number" &&
        [400, 401, 403, 409, 429, 503].includes(err.status);
      setOutcome({ state: "uncertain", message: knownFailure ? err.message :
        "Nije stigla potvrda. Ne ponavljaj zahtev. Proveri stanje na portalu banke." });
    } finally {
      await reload();
      onChanged();
      setSaving(false);
      locked.current = false;
    }
  }

  const local = transactionState(tx);
  const matchesAmount = inspected && inspected.amountMinor > 0 && inspected.amountMinor === tx.amountMinor;
  const matchesStatus = inspected && (inspected.state === local ||
    (local === "cancelled" && inspected.state === "voided") ||
    (local === "refund_pending" && inspected.state === "paid") ||
    (local === "review_required" && inspected.state === "authorized" && tx.orderStatus === "cancelled"));
  const conflict = !!inspected && (!matchesAmount || !matchesStatus);
  const state = !conflict && inspected ? inspected.state : local;
  const explanation = !pending && !conflict && !error && isCard ? cardExplanation(tx, state) : null;
  const outsideWindow = inspected && tx.actions.some(action => action !== "voided") &&
    Date.now() >= Date.parse(inspected.occurredAt) + 168 * 3_600_000;
  const canContinue = !outcome || (outcome.state === "confirmed" && request?.state === "confirmed" &&
    request.id !== previousRequestId.current);
  const canSend = !pending && !error && canContinue && isCard && tx.bankOrderId;
  const available = tx.actions.filter(action => !conflict && !stale && matchesAmount && (action === "voided" || !outsideWindow) &&
    inspected?.state === (action === "refunded" ? "paid" : "authorized"));
  const showOutcome = outcome && (error || !request || request.id === previousRequestId.current ||
    !["uncertain", "processing"].includes(outcome.state));
  function authorize() {
    if (!canSend || !operation || !confirmed || !available.includes(operation)) return;
    if (Date.now() - verifiedAt >= 90_000) {
      setOperation(undefined);
      setConfirmed(false);
      setStale(true);
      return;
    }
    void submit({ action: operation, amountMinor: tx.amountMinor, idempotencyKey: crypto.randomUUID() });
  }

  return <dialog ref={modal} className="tx-dialog" aria-labelledby="tx-detail-title"
    onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <div className="tx-head">
      <div><small>Transakcija</small><h2 id="tx-detail-title">{tx.reference}</h2></div>
      <div className="tx-actions">
        <button type="button" className="tx-button" disabled={busy} onClick={() => void reload(undefined, true)}
          aria-label="Osveži transakciju"><RefreshCw size={17} aria-hidden /></button>
        <button type="button" className="tx-button" disabled={saving} onClick={onClose}
          aria-label="Zatvori detalje"><X size={20} aria-hidden /></button>
      </div>
    </div>
    <div className="tx-content">
      <div className="tx-overview">
        <div className="tx-head"><strong>{amount(tx.amountMinor)}</strong><Status tx={tx} conflict={conflict} /></div>
        <div className="tx-head"><Method tx={tx} /><span>{orderDateTime(tx.createdAt)}</span></div>
      </div>
      {error && <p className="tx-callout" role="alert">Prikaz možda nije ažuran. {error}</p>}
      {saving && <p className="tx-callout" role="status">Čekam odgovor. Ne zatvaraj prozor.</p>}
      {outcome && showOutcome &&
        <p className="tx-callout" data-kind={outcome.state === "confirmed" ? "ok" : "alert"} role="status">{outcome.message}</p>}
      {pending && request && <div className="tx-callout" role="status">
        <strong>{operations[request.operation].noun} · {orderDateTime(request.at)}</strong>
        <p>{request.state === "processing" ? "Zahtev se obrađuje. Status se automatski osvežava." :
          "Ishod zahteva nije poznat. Proveri tačan ishod na portalu banke."} Ne ponavljaj zahtev.</p>
      </div>}
      {request && !showOutcome && request.state === "declined" &&
        <p className="tx-callout">{operations[request.operation].noun} · prethodni zahtev je odbijen. Proveri stanje u banci.</p>}
      {isCard && !pending && <section className="tx-bank" aria-label="Kartično plaćanje">
        {explanation && <div className="tx-guide" data-state={state}>
          <h3>{explanation[0]}</h3>
          <p>{explanation[1]}</p>
          <strong>{explanation[2]}</strong>
        </div>}
        {!tx.bankOrderId ? <p className="tx-callout">Nema ID-a naloga. Proveri pokušaje plaćanja u porudžbini i na portalu banke.</p> : <>
          <div className="tx-check">
            <div aria-live="polite">
              {checking || loading ? <strong>Proveravam stanje u banci…</strong> : inspected ? <>
                <strong>{stale ? "Poslednja provera" : "Banka"} · {labels[inspected.state]} · {amount(inspected.amountMinor)}</strong>
                <small>Vreme u banci · {bankTime(inspected.occurredAt)}</small>
                <small>Provereno · {bankTime(new Date(verifiedAt).toISOString())} · Beograd</small>
              </> : <strong>{inspectionError ? "Provera nije uspela" : "Proveri trenutno stanje"}</strong>}
            </div>
            <button type="button" className="tx-button" onClick={() => void reload(undefined, true)} disabled={busy}>
              <Landmark size={16} aria-hidden /> Proveri u banci
            </button>
          </div>
          {inspectionError && <p className="tx-callout" role="alert">{inspectionError} Prikazana je evidencija prodavnice.</p>}
          {conflict && <p role="alert" className="tx-callout">Stanje ili iznos se razlikuje. Radnje su zaustavljene. Uporedi podatke u porudžbini i na portalu banke.</p>}
          {outsideWindow && !conflict && <p className="tx-callout">Prošlo je sedam dana. Za ovu radnju proveri mogućnosti sa bankom.</p>}
          {stale && tx.actions.length > 0 && <p className="tx-callout">Pre potvrde ponovo izaberi „Proveri u banci“.</p>}
          {!tx.actions.length && !conflict && !busy && !inspectionError && !error && <>
            {["paid", "refund_pending"].includes(state) && <p className="tx-callout">Povraćaj iz admina je zaključan. Proveri da li postoji potvrda prethodne naplate za isti iznos. Ako je povraćaj već izvršen u banci, samo evidentiraj ishod.</p>}
            {state === "authorized" && <p className="tx-callout">Radnja trenutno nije dostupna. Proveri nabavku i predaju kuriru u porudžbini. Ako je usluga nedostupna, osveži kasnije ili proveri portal banke.</p>}
          </>}
          {canSend && tx.actions.length > 0 && <div className="tx-options">
            <div className="tx-actions">
              {tx.actions.map(action => <button type="button" key={action} className="tx-button"
                data-primary="true" aria-pressed={action === operation}
                disabled={busy || !available.includes(action)} onClick={() => { setOperation(action); setConfirmed(false); }}>
                {operations[action].button}
              </button>)}
            </div>
            <small>Radnju šalje prodavnica tek nakon tvoje potvrde. Ne moraš slati mejl banci.</small>
          </div>}
          {canSend && operation && available.includes(operation) && <div className="tx-confirm">
            <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
              <span>{operations[operation].confirm} od <strong>{amount(tx.amountMinor)}</strong> za <strong>{tx.reference}</strong>.</span>
            </label>
            <button type="button" className="tx-button" data-primary="true" disabled={busy || !confirmed} onClick={authorize}>
              <ShieldCheck size={17} aria-hidden /> {operations[operation].submit} · {amount(tx.amountMinor)}
            </button>
          </div>}
        </>}
      </section>}
      {tx.method === "ips_qr" && <p className="tx-callout">
        {["paid", "review_required", "refund_pending"].includes(tx.status) ?
          "Proveri izvod i razlog za povraćaj. Povraćaj izvrši u banci i evidentiraj ga u delu Plaćanje i dostava tek kada banka potvrdi ishod." :
          tx.status === "refunded" ? "Povraćaj je evidentiran." : "Proveri priliv u banci i evidentiraj ga u porudžbini."}
      </p>}
      {tx.method === "cod" && <p className="tx-callout">Za naplatu pouzećem proveri otkupninu i status isporuke u porudžbini.</p>}
      <dl className="tx-info">
        <div><dt>Kupac</dt><dd>{tx.customer}</dd></div>
        <div><dt>Porudžbina</dt><dd>{orderLabels[tx.orderStatus] || tx.orderStatus}</dd></div>
        {tx.shippedAt && <div><dt>Predato kuriru</dt><dd>{orderDateTime(tx.shippedAt)}</dd></div>}
        {id && <div><dt>{isCard ? "ID naloga u banci" : "Poziv na broj"}</dt><dd>
          <button type="button" className="tx-copy" aria-label={"Kopiraj " + id}
            onClick={() => navigator.clipboard?.writeText(id).then(() => setCopy("Kopirano"), () => setCopy("Ručno kopiraj broj."))}>
            <span>{id}</span>{copy === "Kopirano" ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
          </button> <small role="status">{copy}</small></dd></div>}
      </dl>
      {!saving && <div className="tx-links">
        <a href={orderUrl}>Otvori porudžbinu <ArrowUpRight size={16} aria-hidden /></a>
        {isCard && <a href="https://ecommerce.raiffeisenbank.rs/rbrs/merchant/" target="_blank" rel="noopener noreferrer">
          Portal banke <ArrowUpRight size={16} aria-hidden /></a>}
        {tx.method !== "cod" && !pending && !["voided", "refunded", "cancelled", "failed", "expired"].includes(state)
          && (!isCard || !!inspectionError || conflict || !tx.actions.length || outsideWindow) &&
          <a href={"/admin?sekcija=placanje-dostava#admin-placanja-" + encodeURIComponent(tx.reference)}>Evidentiraj potvrdu banke <ArrowUpRight size={16} aria-hidden /></a>}
      </div>}
      {isCard && <details className="tx-manual tx-portal">
        <summary>Kako se prijaviti na portal banke?</summary>
        <p>Na računaru sa instaliranim sertifikatom trgovca otvori „Portal banke“. Izaberi sertifikat MOBITOK-a i prijavi se nalogom koji je banka izdala za taj portal.</p>
        <p>U delu „Transakcije“ izaberi „Pretraži“ i koristi ID naloga u banci. Ako nemaš sertifikat ili pristup, zatraži ih od ovlašćenog lica u MOBITOK-u.</p>
      </details>}
      {canResolve && request && !error && <ResolveRequest key={request.id} request={request}
        tx={tx} busy={busy} submit={submit} />}
      <section className="tx-history">
        <h3>Tok transakcije</h3>
        {tx.events.length ? <ol>{tx.events.map((event, index) =>
          <li key={index}><strong>{event.label}</strong><time dateTime={event.at}>{bankTime(event.at)}</time></li>)}</ol> :
          <small>Nema evidentiranih događaja.</small>}
      </section>
    </div>
  </dialog>;
}

function ResolveRequest({ request, tx, busy, submit }: {
  request: BankRequest; tx: Transaction; busy: boolean;
  submit: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [action, setAction] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !confirmed || !["manual_confirmed", "manual_declined"].includes(action)) return;
    const form = new FormData(event.currentTarget);
    const reference = String(form.get("reference") || "").trim();
    const occurred = new Date(String(form.get("occurred") || ""));
    if (!/^[\p{L}\d_.:/ -]{3,120}$/u.test(reference) || /(?:\d[ -]*){12}/.test(reference)) {
      setError("Unesi referencu potvrde od 3 do 120 znakova, bez dugih nizova cifara i podataka sa kartice.");
      return;
    }
    if (!Number.isFinite(occurred.getTime()) || occurred.getTime() > Date.now()) {
      setError("Unesi tačno vreme ishoda iz banke.");
      return;
    }
    setConfirmed(false);
    setError("");
    void submit({ action, requestId: request.id, reference, occurredAtISO: occurred.toISOString() });
  }
  return <details className="tx-manual">
    <summary>Evidentiraj ishod iz portala banke</summary>
    <form className="tx-confirm" onSubmit={handleSubmit}>
      <p>Unesi samo konačan odgovor banke za ovaj zahtev. Evidencija ne šalje novi zahtev banci.</p>
      <label>Ishod · {operations[request.operation].noun}
        <select required value={action} onChange={event => { setAction(event.target.value); setConfirmed(false); }}>
          <option value="">Izaberi ishod</option>
          <option value="manual_confirmed">Banka je izvršila zahtev</option>
          <option value="manual_declined">Banka je odbila zahtev</option>
        </select>
      </label>
      <label>Referenca potvrde banke
        <input name="reference" required autoComplete="off" minLength={3} maxLength={120} placeholder="Bez podataka o kartici"
          onChange={() => setConfirmed(false)} />
      </label>
      <label>Vreme ishoda · lokalno vreme uređaja
        <input name="occurred" required type="datetime-local" onChange={() => setConfirmed(false)} />
      </label>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} required />
        <span>Proverio/la sam konačan ishod za {tx.reference}, nalog {tx.bankOrderId} i iznos <strong>{amount(tx.amountMinor)}</strong>.</span>
      </label>
      {error && <p className="tx-callout" role="alert">{error}</p>}
      <button type="submit" className="tx-button" data-primary="true" disabled={busy || !action || !confirmed}>Sačuvaj ishod</button>
    </form>
  </details>;
}
