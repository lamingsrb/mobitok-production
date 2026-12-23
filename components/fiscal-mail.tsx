"use client";

import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { CheckCircle2, CircleAlert, FileText, FolderOpen, Mail, Send, X } from "lucide-react";
import { orderDateTime } from "./order-print";
import { FiscalInbox, inboxMessage, type InboxState } from "./fiscal-inbox";
import "./fiscal-mail.css";

type Api = <T>(path: string, init?: RequestInit, timeoutMs?: number) => Promise<T>;
type Status = "pending" | "historical" | "ineligible" | "sending" | "accepted" | "delivered" | "failed" | "bounced" | "unknown";
type DisplayStatus = Status | "awaiting" | "processing" | "review";
export type FiscalMailRecord = {
  order_id: string;
  status: Status;
  attempted_at: string | null;
  accepted_at: string | null;
  delivered_at: string | null;
  updated_at: string | null;
};
type Order = {
  id: string; reference: string; demo: boolean; status: string;
  customer?: { email?: string };
  calculus_export?: { document_id?: string | null } | null;
  fulfillment?: {
    stage: string; fiscal_document_id?: string | null; fiscal_number?: string | null; fiscalized_at?: string | null;
  } | null;
  fiscal_mail?: FiscalMailRecord | null;
};
type Candidate = { order_id: string; reference: string; fiscal_number: string; document_id: string; fiscalized_at: string };
type Directory = { name: string; getFileHandle: (name: string) => Promise<{ getFile: () => Promise<File> }> };
type Picker = { showDirectoryPicker?: (options: { mode: "read" }) => Promise<Directory> };
type Run = {
  actor: string; life: AbortController; watch?: AbortController;
  attempted: Set<string>; reading: Set<string>;
  rejected: Map<string, { signature: string; message: string }>;
  unavailable: Map<string, { count: number; next: number }>;
};
type Connection = { folder: Directory; enabled: boolean };
const path = "/api/admin/fiscal-mail";
const maxBytes = 2 * 1024 * 1024;
const validFiscal = /^[A-Z0-9]{8}-[A-Z0-9]{8}-[1-9]\d{0,9}$/;
const labels: Record<DisplayStatus, string> = {
  awaiting: "Čeka fiskalizaciju", processing: "PDF primljen", review: "Proverite PDF",
  pending: "Čeka PDF", historical: "Pre aktivacije", ineligible: "Van automatskog slanja",
  sending: "Slanje u toku", accepted: "Prihvaćeno za slanje", delivered: "Isporučeno",
  failed: "Slanje nije uspelo", bounced: "Mejl odbijen", unknown: "Ishod nepoznat",
};
const filters = {
  all: "Svi računi", action: "Čeka PDF ili proveru", awaiting: "Čeka fiskalizaciju", pending: "Čeka PDF", review: "Za proveru",
  processing: "PDF primljen", sending: "Slanje u toku", accepted: "Prihvaćeno za slanje", delivered: "Isporučeno", inactive: "Van slanja",
};
type Filter = keyof typeof filters;
const review = (status: DisplayStatus) => ["failed", "bounced", "unknown", "review"].includes(status);
const deliveryUnconfirmed = (record?: FiscalMailRecord | null) => Boolean(record?.status === "accepted" &&
  record.accepted_at && Date.now() - Date.parse(record.accepted_at) >= 72 * 60 * 60 * 1000);
function candidateValid(row: Candidate) {
  return row && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(row.order_id) &&
    /^MT-[A-Z\d]{10}$/.test(row.reference) && /^[1-9]\d{0,9}$/.test(row.document_id) &&
    validFiscal.test(row.fiscal_number) && Number.isFinite(Date.parse(row.fiscalized_at));
}

function pendingCandidate(order: Order): Candidate | null {
  const fulfillment = order.fulfillment;
  if (order.demo || order.status === "cancelled" || !fulfillment || ["returned", "cancelled"].includes(fulfillment.stage) ||
      order.fiscal_mail?.status !== "pending" || order.fiscal_mail.order_id !== order.id ||
      !fulfillment.fiscal_document_id || fulfillment.fiscal_document_id !== order.calculus_export?.document_id ||
      !fulfillment.fiscal_number || !fulfillment.fiscalized_at ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(order.customer?.email ?? "")) return null;
  const candidate = { order_id: order.id, reference: order.reference, fiscal_number: fulfillment.fiscal_number,
    document_id: fulfillment.fiscal_document_id, fiscalized_at: fulfillment.fiscalized_at };
  return candidateValid(candidate) ? candidate : null;
}

// Client checks avoid reading oversized or still-open files. The server verifies
// the document contents and recipient independently before claiming the send.
const badFile = (file: File) => !/\.pdf$/i.test(file.name) || !file.size || file.size > maxBytes;
async function readPdf(file: File) {
  if (badFile(file)) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const decoder = new TextDecoder();
  if (!decoder.decode(bytes.subarray(0, 5)).startsWith("%PDF-") ||
      !decoder.decode(bytes.slice(-1024)).includes("%%EOF")) return null;
  let data = "";
  for (let offset = 0; offset < bytes.length; offset += 16384)
    data += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(data);
}

const invalidFile = "Izaberite originalni PDF do 2 MB. Proverite da li je snimanje završeno.";
export function useFiscalMail(
  actor: string | null, activeUser: RefObject<string | null>, api: Api, orders: Order[],
  refresh: (signal: AbortSignal) => Promise<void>, fiscalInboxEnabled = false,
) {
  const run = useRef<Run | null>(null);
  const latest = useRef(orders);
  useEffect(() => { latest.current = orders; }, [orders]);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [inbox, setInbox] = useState<InboxState | null>(null);
  const lastSubmission = useRef<string | null>(null);
  const [progress, setProgress] = useState("");
  const [issue, setIssue] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [local, setLocal] = useState<Record<string, Status>>({});
  const [rejection, setRejection] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(false);
  const [scan, setScan] = useState(0);
  const supportsFolders = typeof window !== "undefined" && typeof (window as Window & Picker).showDirectoryPicker === "function";
  const current = useCallback((task: Run) => !task.life.signal.aborted &&
    run.current === task && task.actor === activeUser.current, [activeUser]);

  // Handles, files and tentative outcomes never enter local/session storage.
  useEffect(() => {
    setConnection(null); setLocal({}); setRejection({}); setFilter("all"); setIssue(""); setProgress(""); setChecking(false);
    setInbox(null); lastSubmission.current = null;
    if (!actor) return;
    const task: Run = { actor, life: new AbortController(), attempted: new Set(), reading: new Set(),
      rejected: new Map(), unavailable: new Map() };
    run.current = task;
    return () => { task.watch?.abort(); task.life.abort(); run.current = null; };
  }, [actor]);

  const stop = useCallback(() => {
    run.current?.watch?.abort();
    setConnection(null); setProgress(""); setIssue(""); setChecking(false);
  }, []);

  const inboxChanged = useCallback((next: InboxState) => {
    const task = run.current;
    if (!task || !current(task)) return;
    if (next.mode !== "off") stop();
    setInbox(next);
    const submitted = next.recent.find(row => row.status === "submitted");
    if (submitted && lastSubmission.current !== submitted.updated_at) {
      lastSubmission.current = submitted.updated_at;
      void refresh(task.life.signal);
    }
  }, [current, refresh, stop]);
  const direct = fiscalInboxEnabled && inbox?.mode === "live";
  function receiptFor(order: Order) {
    const fiscal = order.fulfillment;
    if (!direct || !fiscal?.fiscal_number || fiscal.fiscal_document_id !== order.calculus_export?.document_id) return;
    return inbox?.recent.find(row => row.fiscal_number === fiscal.fiscal_number)?.status;
  }

  async function choose() {
    const task = run.current;
    if (!task || !current(task)) return;
    setIssue("");
    try {
      const folder = await (window as Window & Picker).showDirectoryPicker!({ mode: "read" });
      if (current(task)) setConnection({ folder, enabled: false });
    } catch (error) {
      if (current(task) && !(error instanceof DOMException && error.name === "AbortError"))
        setIssue("Ne mogu da otvorim fasciklu. Proverite dozvolu za čitanje ili izaberite PDF uz porudžbinu.");
    }
  }

  const submit = useCallback(async (task: Run, row: Candidate, file: File, signal: AbortSignal, confirmedEmail?: string) => {
    const id = row.order_id;
    if (!current(task) || signal.aborted || task.attempted.has(id) || task.reading.has(id)) return "";
    const signature = file.name + "/" + file.size + "/" + file.lastModified;
    const rejected = task.rejected.get(id);
    if (!confirmedEmail && rejected?.signature === signature) return rejected.message;
    const unavailable = task.unavailable.get(id);
    if (!confirmedEmail && unavailable && unavailable.next > Date.now()) return "Čeka ponovnu proveru Poreske uprave.";
    task.reading.add(id);
    try {
      const pdfBase64 = await readPdf(file).catch(() => null);
      if (!pdfBase64) return invalidFile;
      if (!current(task) || signal.aborted) return "";
      // A row not loaded in the 100-order list can still be a current server
      // candidate. Any conflict with a visible order must stop the upload.
      const visible = latest.current.find(order => order.id === id);
      if (visible || confirmedEmail !== undefined) {
        const candidate = visible && pendingCandidate(visible);
        if (!candidate || candidate.reference !== row.reference || candidate.document_id !== row.document_id ||
            candidate.fiscal_number !== row.fiscal_number || (confirmedEmail !== undefined && visible?.customer?.email !== confirmedEmail))
          return "Podaci porudžbine su se promenili. Osvežite pregled.";
      }
      task.attempted.add(id);
      task.rejected.delete(id);
      setRejection(previous => ({ ...previous, [id]: "" }));
      setLocal(previous => ({ ...previous, [id]: "sending" }));
      let outcome: Status = "unknown";
      try {
        const result = await api<{ status: Status }>(path, { method: "POST", signal: task.life.signal,
          body: JSON.stringify({ orderId: id, documentId: row.document_id, fiscalNumber: row.fiscal_number, pdfBase64 }) }, 60_000);
        if (["accepted", "failed", "unknown"].includes(result.status)) outcome = result.status;
      } catch (error) {
        const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 0;
        const unverified = status === 503 && error instanceof Error &&
          error.message === "Provera računa u Poreskoj upravi trenutno nije dostupna. Račun nije poslat.";
        if (current(task) && (unverified || [400, 409, 413, 422, 429].includes(status))) {
          const message = error instanceof Error ? error.message : "Proverite račun i podatke porudžbine.";
          task.attempted.delete(id);
          if (unverified && !confirmedEmail && (unavailable?.count ?? 0) < 2) {
            const count = (unavailable?.count ?? 0) + 1;
            task.unavailable.set(id, { count, next: Date.now() + count * 30_000 });
          } else task.rejected.set(id, { signature, message });
          setRejection(previous => ({ ...previous, [id]: message }));
          setLocal(previous => ({ ...previous, [id]: "pending" }));
          await refresh(task.life.signal);
          return message;
        }
        // A lost response can follow a successful submission. Do not replay.
      }
      if (current(task)) {
        setLocal(previous => ({ ...previous, [id]: outcome }));
        await refresh(task.life.signal);
      }
      return outcome === "accepted" ? "" : labels[outcome] + ". Proverite evidenciju pre daljeg postupanja.";
    } finally { task.reading.delete(id); }
  }, [api, current, refresh]);

  useEffect(() => {
    const task = run.current;
    if (!task || !connection?.enabled || !current(task)) return;
    const folder = connection.folder;
    const controller = new AbortController();
    task.watch = controller;
    const { signal } = controller;
    const watching = () => current(task) && !signal.aborted;
    let timer: number | undefined;
    let delay = 30_000;
    async function poll(session: Run) {
      if (!watching()) return;
      setChecking(true);
      let warning = "";
      try {
        const result = await api<{ candidates: Candidate[]; ready: boolean }>(path, { signal });
        if (!watching()) return;
        if (result.ready !== true || !Array.isArray(result.candidates)) {
          warning = "Slanje trenutno nije dostupno. Proverite podešavanja mejla i Calculus vezu.";
          delay = Math.min(240_000, delay * 2);
          return;
        }
        delay = 30_000;
        let waiting = 0;
        const numbers = new Set<string>();
        const duplicates = new Set<string>();
        for (const row of result.candidates) {
          if (!candidateValid(row)) continue;
          if (numbers.has(row.fiscal_number)) duplicates.add(row.fiscal_number);
          numbers.add(row.fiscal_number);
        }
        for (const row of result.candidates) {
          if (!watching()) return;
          if (!candidateValid(row) || duplicates.has(row.fiscal_number)) {
            warning ||= "Proverite nevažeći ili ponovljen broj računa u Calculusu.";
            continue;
          }
          if (session.attempted.has(row.order_id)) continue;
          const filename = row.fiscal_number + ".pdf";
          try {
            const handle = await folder.getFileHandle(filename);
            if (!watching()) return;
            const file = await handle.getFile();
            if (file.name !== filename) { warning ||= "Naziv PDF-a mora tačno odgovarati broju računa."; continue; }
            const error = await submit(session, row, file, signal);
            if (error) warning ||= row.reference + " · " + error;
          } catch (error) {
            if (!watching()) return;
            if (error instanceof DOMException && error.name === "NotFoundError") { waiting++; continue; }
            if (error instanceof DOMException && error.name === "NotAllowedError") {
              stop(); setIssue("Prekinut je pristup fascikli. Ponovo je izaberite za nastavak.");
              return;
            }
            warning ||= "Ne mogu da pročitam PDF za " + row.reference + ". Proverite datoteku.";
          }
        }
        if (watching()) {
          setProgress("Provereno " + orderDateTime(new Date().toISOString()) + " · Čeka datoteku " + waiting);
          if (result.candidates.some(row => !session.attempted.has(row?.order_id))) await refresh(signal);
        }
      } catch {
        delay = Math.min(240_000, delay * 2);
        warning = "Provera trenutno nije dostupna. Pokušaću ponovo kad se veza uspostavi.";
      } finally {
        if (watching()) {
          setIssue(warning); setChecking(false);
          timer = window.setTimeout(() => void poll(session), delay);
        }
      }
    }
    void poll(task);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [api, connection, current, refresh, scan, stop, submit]);

  function statusFor(order: Order): DisplayStatus | null {
    const record = order.fiscal_mail;
    if (order.demo || !record || record.order_id !== order.id) return null;
    if (record.status === "ineligible" && ["received", "reviewing"].includes(order.status) &&
        order.fulfillment && !order.fulfillment.fiscal_number &&
        ["awaiting_goods", "ready_to_pack", "packed"].includes(order.fulfillment.stage)) return "awaiting";
    if (record.status !== "pending") return record.status;
    if (local[order.id] && local[order.id] !== "pending") return local[order.id];
    const result = receiptFor(order);
    if (result === "review" || result === "duplicate") return "review";
    if (result === "queued" || result === "retry" || result === "submitted") return "processing";
    return "pending";
  }
  function matches(order: Order, selected: Filter = filter) {
    const status = statusFor(order);
    if (selected === "all") return true;
    if (!status) return false;
    if (selected === "action") return status === "pending" || review(status) || deliveryUnconfirmed(order.fiscal_mail);
    if (selected === "review") return review(status) || deliveryUnconfirmed(order.fiscal_mail);
    if (selected === "inactive") return status === "historical" || status === "ineligible";
    return status === selected;
  }
  const control = (
    <section className="fmail-tools" aria-label="Slanje fiskalnih računa">
      <div className="fmail-top">
        <h3><Mail size={17} aria-hidden="true" /> Fiskalni računi mejlom</h3>
        <label>Prikaz računa
          <select className="field" value={filter} onChange={event => setFilter(event.target.value as Filter)}>
            {(Object.keys(filters) as Filter[]).map(value =>
              <option key={value} value={value}>{filters[value]} ({orders.filter(order => matches(order, value)).length})</option>)}
          </select>
        </label>
        <button className="button button-light" type="button" aria-pressed={filter === "action"} onClick={() => setFilter(filter === "action" ? "all" : "action")}>
          Za obradu ({orders.filter(order => matches(order, "action")).length})
        </button>
      </div>
      {fiscalInboxEnabled && actor && <FiscalInbox key={actor} api={api} state={inbox}
        onChange={inboxChanged} folderActive={!!connection?.enabled} />}
      {fiscalInboxEnabled && inbox?.mode !== "off" ? null : connection?.enabled ? (
        <div className="fmail-folder">
          <p><strong>Aktivno · {connection.folder.name}</strong> Držite ovaj admin otvoren na ovom računaru.</p>
          <button type="button" className="button button-light" disabled={checking} onClick={() => setScan(value => value + 1)}>
            {checking ? "Provera u toku…" : "Proveri fasciklu"}
          </button>
          <button type="button" className="button button-light" onClick={stop}>Zaustavi praćenje</button>
          {progress && <small>{progress}</small>}
        </div>
      ) : connection ? (
        <div className="fmail-folder">
          <p><strong>{connection.folder.name}</strong> Uključivanjem odobravate automatsko slanje proverenih PDF računa na mejl iz porudžbine.
            Obuhvata račune koji čekaju PDF i buduće račune. Provera ide na oko 30 sekundi dok je admin otvoren na ovom računaru.</p>
          <button type="button" className="button button-dark" onClick={() => setConnection({ ...connection, enabled: true })}>
            Uključi automatsko slanje
          </button>
          <button type="button" className="button button-light" onClick={stop}>Odustani</button>
        </div>
      ) : supportsFolders ? (
        <div className="fmail-folder">
          <p><strong>Rezervna opcija · fascikla</strong> Sačuvajte originalni PDF iz Calculusa pod imenom <strong>broj fiskalnog računa.pdf</strong>. Možete ga izabrati i uz porudžbinu.</p>
          <button type="button" className="button button-light" onClick={() => void choose()}>
            <FolderOpen size={16} aria-hidden="true" /> Izaberi fasciklu za slanje
          </button>
        </div>
      ) : (
        <div className="fmail-folder">
          <p>Izaberite originalni PDF uz porudžbinu koja čeka račun i potvrdite slanje kupcu.</p>
          <small>Za automatsko slanje {fiscalInboxEnabled ? "povežite kasu sa PDFCreator-om." : "otvorite admin na računaru u podržanom pregledaču."}</small>
        </div>
      )}
      {issue && <p className="fmail-warning" role="status">{issue}</p>}
    </section>
  );
  function panel(order: Order, locked: boolean) {
    const status = statusFor(order);
    if (!status || !order.fiscal_mail) return null;
    const candidate = pendingCandidate(order);
    const email = order.customer?.email;
    return <FiscalMailPanel key={JSON.stringify([order.id, email, candidate?.document_id, candidate?.fiscal_number, status, !!connection?.enabled, direct])}
      order={order} record={order.fiscal_mail} status={status} candidate={candidate} watching={!!connection?.enabled}
      direct={direct} received={receiptFor(order)} supportsFolders={supportsFolders && (!fiscalInboxEnabled || inbox?.mode === "off")}
      locked={locked} rejected={rejection[order.id]} onVerify={async file => {
        const task = run.current;
        if (!task || !current(task) || !candidate || !email || connection?.enabled) return "Proverite porudžbinu.";
        const pdfBase64 = await readPdf(file).catch(() => null);
        if (!pdfBase64) return invalidFile;
        if (!current(task) || task.life.signal.aborted) return "Provera je prekinuta.";
        try {
          const result = await api<{ verified: boolean; sent: boolean }>(path + "/verify", {
            method: "POST", signal: task.life.signal,
            body: JSON.stringify({ orderId: order.id, documentId: candidate.document_id,
              fiscalNumber: candidate.fiscal_number, pdfBase64 }),
          }, 65_000);
          if (!current(task) || !result.verified || result.sent !== false) return "Provera nije potvrđena.";
          setRejection(previous => ({ ...previous, [order.id]: "" }));
          return "";
        } catch (err) {
          return err instanceof Error ? err.message : "Provera nije uspela. Račun nije poslat.";
        }
      }} onSubmit={async file => {
        const task = run.current;
        if (!task || !current(task) || !candidate || !email || connection?.enabled) return "Proverite porudžbinu.";
        return submit(task, candidate, file, task.life.signal, email);
      }} />;
  }
  return { control, panel, matches, stop, filter, resetFilter: () => setFilter("all") };
}

function FiscalMailPanel({ order, record, status, candidate, watching, supportsFolders, direct, received, locked, rejected, onVerify, onSubmit }: {
  onVerify: (file: File) => Promise<string>;
  order: Order; record: FiscalMailRecord; status: DisplayStatus; candidate: Candidate | null;
  direct: boolean; received?: string;
  watching: boolean; supportsFolders: boolean; locked: boolean; rejected?: string; onSubmit: (file: File) => Promise<string>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [verification, setVerification] = useState<"new" | "checking" | "ok" | "error">("new");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const inputId = useId();
  const history = [
    ["Pokušaj", record.attempted_at], ["Prihvaćeno", record.accepted_at], ["Isporučeno", record.delivered_at],
    ...(review(status) ? [[labels[status], record.updated_at]] : []),
  ].filter((row): row is [string, string] => Boolean(row[1]));
  const reason = {
    processing: inboxMessage(received ?? ""),
    review: inboxMessage(received ?? ""),
    awaiting: "Kad Calculus potvrdi fiskalni broj, proverićemo uslove za slanje računa.",
    pending: !candidate ? "Proverite mejl kupca i vezu računa sa fakturom." : watching
      ? "Automatsko slanje prati fasciklu. Za ručni izbor prvo zaustavite praćenje."
      : direct ? (received ? inboxMessage(received) : "Čeka se PDF iz kase. Izaberite ga ručno samo ako ga niste poslali preko PDFCreator-a.")
        : "Izaberite originalni PDF iz Calculusa ili preuzeti prilog iz mejla, do 2 MB.",
    historical: "Raniji računi se ne šalju naknadno.",
    ineligible: "Proverite podatke porudžbine i fiskalizaciju.",
    sending: "Sačekajte potvrdu servisa. Ne šaljite ponovo.",
    accepted: deliveryUnconfirmed(record)
      ? "Za 72 sata nije stigla potvrda isporuke. Proverite ishod u servisu za mejl pre daljeg postupanja."
      : "Servis je prihvatio mejl. Potvrdu isporuke proveravamo do 72 sata.",
    delivered: "Prijemni server je prihvatio mejl.",
    failed: "Proverite evidenciju slanja. Slanje se ne ponavlja automatski.",
    bounced: "Proverite adresu kupca. Prijemni server je odbio mejl.",
    unknown: "Proverite ishod u servisu za mejl. Ne šaljite ponovo.",
  }[status];
  return (
    <section className="fmail-order" aria-label="Fiskalni račun mejlom" data-status={status}>
      <div className="fmail-top">
        <h5><Mail size={15} aria-hidden="true" /> Fiskalni račun mejlom</h5>
        <strong className="fmail-state" role="status">
          {review(status) ? <CircleAlert size={15} aria-hidden="true" /> : status === "delivered" ? <CheckCircle2 size={15} aria-hidden="true" /> : null}
          {labels[status]}
        </strong>
      </div>
      <p>{reason}</p>
      {status !== "awaiting" && <dl>
        <div><dt>Mejl iz porudžbine</dt><dd>{order.customer?.email || "Nije unet"}</dd></div>
        <div><dt>Naslov</dt><dd>Fiskalni račun za porudžbinu {order.reference}</dd></div>
      </dl>}
      {history.length > 0 && <ol aria-label="Tok slanja">{history.map(([label, value]) =>
        <li key={label}><strong>{label}</strong><time dateTime={value}>{orderDateTime(value)}</time></li>)}</ol>}
      {status === "pending" && candidate && <>
        {!file && rejected && <p className="fmail-warning" role="alert">{rejected}</p>}
        {!direct && <small>{supportsFolders ? "Očekivano ime za automatsko slanje" : "Predloženo ime datoteke"} · <strong>{candidate.fiscal_number}.pdf</strong></small>}
        {!watching && <div className="fmail-manual">
          <input id={inputId} type="file" accept="application/pdf,.pdf" disabled={working || locked}
            onChange={event => {
              const selected = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              setVerification("new");
              setError(selected && badFile(selected) ? invalidFile : "");
              setFile(selected && !badFile(selected) ? selected : null);
            }} />
          <label htmlFor={inputId} className="button button-light"><FileText size={16} aria-hidden="true" /> Izaberi PDF računa</label>
          <details>
            <summary>QR kod se slabo vidi?</summary>
            <p>Preuzmite originalni PDF iz kase ili mejla. Provera čita sam fajl, čak i kad je umanjen prikaz mutan.</p>
            <p>Ako provera ne uspe, u kasi ponovo sačuvajte isti račun u izvornoj veličini. Proverite da li je ceo QR kod na jednoj strani, sa belom ivicom. Slika ekrana nije dovoljna.</p>
          </details>
          {error && (file || error !== rejected) && <p role="alert" className="fmail-warning">{error}</p>}
          {file && <>
            <p>Prilog <strong>{file.name}</strong> · {Math.ceil(file.size / 1024)} KB</p>
            <button type="button" className="button button-light" disabled={working || locked} onClick={async () => {
              if (working || locked) return;
              setWorking(true);
              setError("");
              setVerification("checking");
              try {
                const issue = await onVerify(file);
                setError(issue);
                setVerification(issue ? "error" : "ok");
              } finally { setWorking(false); }
            }}>
              <FileText size={15} aria-hidden="true" />
              {verification === "checking" ? "Proveravam račun…" : "Proveri PDF bez slanja"}
            </button>
            {verification === "ok" && <p role="status">QR kod, iznos i broj računa odgovaraju porudžbini. Mejl nije poslat.</p>}
            <p>Potvrdite slanje ovog računa na <strong>{order.customer?.email}</strong> za porudžbinu <strong>{order.reference}</strong>.</p>
            <button type="button" className="button button-dark" disabled={working || locked || verification === "error"} onClick={async () => {
              if (working || locked || verification === "error") return;
              setWorking(true);
              setVerification("new");
              try { setError(await onSubmit(file)); } finally { setWorking(false); }
            }}><Send size={15} aria-hidden="true" /> {working && verification !== "checking" ? "Provera PDF-a…" : "Potvrdi i pošalji račun"}</button>
            <button type="button" className="button button-light" disabled={working} onClick={() => { setFile(null); setError(""); }}>
              <X size={15} aria-hidden="true" /> Odustani
            </button>
          </>}
        </div>}
      </>}
    </section>
  );
}
