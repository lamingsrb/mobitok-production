"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { ArrowRight, CircleCheck, Clock3, Download, FileCheck2, Info, LoaderCircle, Search, TriangleAlert } from "lucide-react";
import { requestWithDeadline } from "@/lib/request-deadline";
import { SUPPLIER_CATALOGS, type SupplierCatalog } from "@/lib/supplier-source-types";
import { getClient } from "@/lib/supabase-browser";
import type { CalculusAutomation } from "./order-fulfillment";
import "./admin-calculus-settings.css";

export type CalculusTransferSettings = {
  automaticEnabled: boolean;
  counts: { pending: number; review: number; exported: number; cancelledDocuments?: number };
  updatedAt: string | null;
  automation?: CalculusAutomation;
};

export type CalculusWarehouse = { id: string; code: string; name: string };

type Props = {
  enabled: boolean;
  settings: CalculusTransferSettings | null;
  warehouse?: CalculusWarehouse | null;
  saving: boolean;
  automationSaving?: boolean;
  onSaveFiscalTracking?: (enabled: boolean) => void;
  error?: string;
  onSave: (automaticEnabled: boolean) => void;
  onOpenOrders?: () => void;
  mappingApi?: MappingApi;
};

type MappingApi = <T>(path: string, init?: RequestInit) => Promise<T>;
type MappingProduct = {
  id: string;
  name: string;
  sku: string | null;
  articleCode: string | null;
  taxCode: string | null;
};

const countFormat = new Intl.NumberFormat("sr-Latn-RS");
const dateFormat = new Intl.DateTimeFormat("sr-Latn-RS", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/Belgrade",
});
const metrics = [
  { key: "pending", label: "U redu za prenos", icon: Clock3 },
  { key: "review", label: "Za proveru", icon: TriangleAlert },
  { key: "exported", label: "Nacrti u Calculusu", icon: CircleCheck },
] as const;

function TransferModeForm({ enabled, settings, saving, onSave }: Pick<Props, "enabled" | "settings" | "saving" | "onSave">) {
  const helpId = useId();
  const labelId = useId();
  const savedMode = settings?.automaticEnabled ?? false;
  const [automatic, setAutomatic] = useState(savedMode);
  const disabled = !settings || saving || (!enabled && !savedMode);
  const updated = settings?.updatedAt ? new Date(settings.updatedAt) : null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!disabled && automatic !== savedMode) onSave(automatic);
  }

  return (
    <form className="admin-calculus-mode" onSubmit={submit} aria-label="Režim prenosa u Calculus">
      <label className="admin-calculus-toggle">
        <span>
          <strong id={labelId}>Automatski šalji porudžbine u Calculus</strong>
          <small id={helpId}>
            Čim kupac poruči pouzećem, ili čim je uplata karticom ili IPS QR kodom potvrđena, porudžbina ulazi u Calculus
            kao nacrt fakture maloprodaje (FA POS, FA WEB ili FA IPS) sa podacima kupca. Kod otkaza se proverava
            da li se nacrt sme obrisati. Fiskalizovane i povezane dokumente rešava knjigovođa.
          </small>
        </span>
        <input type="checkbox" role="switch" checked={automatic} disabled={disabled} aria-labelledby={labelId} aria-describedby={helpId}
          onChange={(event) => setAutomatic(event.target.checked)} />
        <span aria-hidden="true" className="admin-calculus-switch" />
      </label>
      <div className="admin-calculus-actions">
        <button className="button button-dark" type="submit" disabled={disabled || automatic === savedMode}>
          {saving && <LoaderCircle className="account-spin" size={16} aria-hidden="true" />}
          {saving ? "Čuvanje…" : "Sačuvaj režim prenosa"}
        </button>
        {updated && Number.isFinite(updated.getTime()) && (
          <small>Režim sačuvan <time dateTime={updated.toISOString()}>{dateFormat.format(updated)}</time></small>
        )}
      </div>
    </form>
  );
}

const exportPath = "/api/admin/calculus/articles";
type ExportSupplier = "all" | SupplierCatalog;
type ExportFormat = "xls" | "xlsx";
type ExportKind = "import" | "review";
type ExportScope = "new" | "all";
type ExportResult = { rows: number; skipped: number; file: Blob | null; name: string; batch: number | null; missing: number };
type ArticleBatch = { id: number; kind: "baseline" | "export"; supplier: string; rows: number; note: string | null; createdAt: string };
type ArticleImport = {
  enabled: boolean; added: number; lastAddedAt: string | null; waiting: number | null;
  review: { code: string; issue: string | null }[]; reviewTotal: number;
};
type ArticleRegister = { total: number; batches: ArticleBatch[]; automatic?: ArticleImport | null };
type ExportFeedback = { error?: boolean; text: string };

class ExportFailure extends Error {}

function pluralSr(count: number, one: string, few: string, many: string) {
  const ones = count % 10;
  const tens = count % 100;
  if (ones === 1 && tens !== 11) return one;
  if (ones >= 2 && ones <= 4 && (tens < 12 || tens > 14)) return few;
  return many;
}

function exportSummary({ rows, skipped }: ExportResult) {
  const preuzeto = rows ? `${pluralSr(rows, "Preuzet", "Preuzeta", "Preuzeto")} ${countFormat.format(rows)} ` +
    `${pluralSr(rows, "artikal", "artikla", "artikala")}.` : "Nema artikala za izvoz.";
  return preuzeto + (skipped ? ` ${pluralSr(skipped, "Izostavljen", "Izostavljena", "Izostavljeno")} ` +
    `${countFormat.format(skipped)} ${pluralSr(skipped, "sporan red", "sporna reda", "spornih redova")}.` : "");
}

function exportFileName(disposition: string | null, format: ExportFormat, kind: ExportKind) {
  const name = /filename="([^"]+)"/.exec(disposition ?? "")?.[1];
  if (name) return name.replace(/[^\w.-]/g, "_");
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade" }).format();
  return `mobitok-calculus-${kind === "review" ? "sporni-redovi" : "artikli"}-${day}.${format}`;
}

// Isti tok prijave kao admin API pomoćnik (Bearer token sesije), ali odgovor je fajl, ne JSON.
function requestArticleList(supplier: ExportSupplier, format: ExportFormat, kind: ExportKind, scope: ExportScope | { batch: number }) {
  return requestWithDeadline<ExportResult>(async (signal) => {
    const current = await getClient()?.auth.getSession();
    if (current?.error) throw new ExportFailure("Prijava trenutno nije dostupna. Pokušaj ponovo.");
    const token = current?.data.session?.access_token;
    if (!token) throw new ExportFailure("Prijavi se da nastaviš.");
    signal.throwIfAborted();
    const response = await fetch(exportPath, {
      method: "POST",
      signal,
      cache: "no-store",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        supplier, format,
        ...(kind === "review" ? { kind } : typeof scope === "object" ? { batch: scope.batch } : { scope }),
      }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new ExportFailure(
        typeof payload.error === "string" ? payload.error : "Šifarnik trenutno nije preuzet. Pokušaj ponovo.",
      );
    }
    const rows = Number(response.headers.get("X-Export-Rows")) || 0;
    const skipped = Number(response.headers.get("X-Export-Skipped-Rows")) || 0;
    const batch = Number(response.headers.get("X-Export-Batch")) || null;
    const missing = Number(response.headers.get("X-Export-Missing-Rows")) || 0;
    if (response.status === 204) return { rows, skipped, file: null, name: "", batch, missing };
    const file = await response.blob();
    return { rows, skipped, file, batch, missing, name: exportFileName(response.headers.get("Content-Disposition"), format, kind) };
  }, { timeoutMs: 310_000 });
}

function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Veliki fajl: adresa ostaje važeća dok preglednik ne preuzme sadržaj.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function newArticlesSummary(result: ExportResult, register: ArticleRegister | null) {
  if (!result.file || result.batch === null) {
    return "Nema novih artikala od poslednjeg preuzimanja. Svi vidljivi artikli su već bili u ranijim fajlovima" +
      (register ? ` (ukupno ${countFormat.format(register.total)} ${pluralSr(register.total, "šifra", "šifre", "šifara")}).` : ".");
  }
  return `Preuzet paket ${result.batch}: ${countFormat.format(result.rows)} ` +
    `${pluralSr(result.rows, "nov artikal", "nova artikla", "novih artikala")}. Uvezite ga u Calculus; ` +
    "sledeće preuzimanje ih neće ponoviti.";
}

function batchLabel(batch: ArticleBatch) {
  const when = new Date(batch.createdAt);
  const date = Number.isFinite(when.getTime()) ? dateFormat.format(when) : "";
  const supplier = batch.supplier === "all" ? "" : ` · ${SUPPLIER_CATALOGS.find(({ id }) => id === batch.supplier)?.label ?? batch.supplier}`;
  return batch.kind === "baseline"
    ? `Početni presek${date ? ` · ${date}` : ""}`
    : `Paket ${batch.id}${supplier}${date ? ` · ${date}` : ""}`;
}

function ArticleImportControls({ api, status, onChange }: {
  api: MappingApi; status: ArticleImport; onChange: (status: ArticleImport) => void;
}) {
  const labelId = useId();
  const helpId = useId();
  const [automatic, setAutomatic] = useState(status.enabled);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const last = status.lastAddedAt ? new Date(status.lastAddedAt) : null;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || automatic === status.enabled) return;
    setSaving(true);
    setError("");
    try {
      const result = await api<{ automatic: ArticleImport }>(exportPath, {
        method: "PUT", body: JSON.stringify({ automaticEnabled: automatic }),
      });
      onChange(result.automatic);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Podešavanje nije sačuvano. Pokušaj ponovo.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="admin-calculus-mode" onSubmit={(event) => void save(event)} aria-label="Automatski unos artikala u Calculus"
      data-testid="calculus-article-import">
      <label className="admin-calculus-toggle">
        <span>
          <strong id={labelId}>Automatski unosi nove artikle u Calculus</strong>
          <small id={helpId}>
            Svakog jutra sajt sam upisuje nove artikle: šifra dobavljača, naziv, kom i PDV20, bez cena i količina.
            Ako artikal iz porudžbine nedostaje, unosi se pre slanja nacrta. Postojeći artikli se ne menjaju.
          </small>
        </span>
        <input type="checkbox" role="switch" checked={automatic} disabled={saving} aria-labelledby={labelId} aria-describedby={helpId}
          onChange={(event) => setAutomatic(event.target.checked)} />
        <span aria-hidden="true" className="admin-calculus-switch" />
      </label>
      <div className="admin-calculus-actions">
        <button className="button button-dark" type="submit" disabled={saving || automatic === status.enabled}>
          {saving && <LoaderCircle className="account-spin" size={16} aria-hidden="true" />}
          {saving ? "Čuvanje…" : "Sačuvaj unos artikala"}
        </button>
        <small>
          Uneto: {countFormat.format(status.added)}
          {status.waiting !== null && <> · Čeka: {countFormat.format(status.waiting)}</>}
          {" "}· Za proveru: {countFormat.format(status.reviewTotal)}
          {last && Number.isFinite(last.getTime()) && <> · Poslednji unos <time dateTime={last.toISOString()}>{dateFormat.format(last)}</time></>}
        </small>
      </div>
      {error && <p className="admin-calculus-error" role="alert"><TriangleAlert size={17} aria-hidden="true" />{error}</p>}
      {status.review.length > 0 && (
        <details className="admin-calculus-batches">
          <summary>Artikli za proveru ({countFormat.format(status.reviewTotal)})</summary>
          <ul>
            {status.review.map(({ code, issue }) => (
              <li key={code}><span><strong>{code}</strong><small>{issue ?? "Unos nije potvrđen."}</small></span></li>
            ))}
          </ul>
        </details>
      )}
    </form>
  );
}

function ArticleExport({ api }: { api: MappingApi }) {
  const titleId = useId();
  const groupId = useId();
  const reviewHelpId = useId();
  const scopeHelpId = useId();
  const [supplier, setSupplier] = useState<ExportSupplier>("all");
  const [format, setFormat] = useState<ExportFormat>("xls");
  const [scope, setScope] = useState<ExportScope>("new");
  const [busy, setBusy] = useState<ExportKind | `batch-${number}` | null>(null);
  const [feedback, setFeedback] = useState<ExportFeedback | null>(null);
  const [reviewFeedback, setReviewFeedback] = useState<ExportFeedback | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [register, setRegister] = useState<ArticleRegister | null>(null);
  const [registerRevision, setRegisterRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api<ArticleRegister>(exportPath, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted && Array.isArray(result?.batches)) setRegister(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setRegister(null);
      });
    return () => controller.abort();
  }, [api, registerRevision]);

  function clearFeedback() {
    setFeedback(null);
    setReviewFeedback(null);
    setSkipped(0);
  }

  async function downloadBatch(batch: number) {
    if (busy) return;
    setBusy(`batch-${batch}`);
    clearFeedback();
    try {
      const result = await requestArticleList("all", format, "import", { batch });
      if (result.file) saveFile(result.file, result.name);
      setFeedback({
        text: result.file
          ? `Ponovo preuzet paket ${batch}: ${countFormat.format(result.rows)} ${pluralSr(result.rows, "artikal", "artikla", "artikala")}.` +
            (result.missing ? ` ${countFormat.format(result.missing)} ${pluralSr(result.missing, "artikal više nije", "artikla više nisu", "artikala više nije")} na sajtu.` : "")
          : "Artikli iz tog paketa više nisu na sajtu.",
      });
    } catch (error) {
      setFeedback({
        error: true,
        text: error instanceof ExportFailure ? error.message : "Veza trenutno nije dostupna. Proveri internet i pokušaj ponovo.",
      });
    } finally {
      setBusy(null);
    }
  }

  async function download(kind: ExportKind) {
    if (busy) return;
    setBusy(kind);
    if (kind === "import") clearFeedback();
    else setReviewFeedback(null);
    try {
      const result = await requestArticleList(supplier, kind === "review" ? "xlsx" : format, kind, scope);
      if (result.file) saveFile(result.file, result.name);
      if (kind === "import") {
        setSkipped(result.skipped);
        setFeedback({ text: scope === "new" ? newArticlesSummary(result, register) : exportSummary(result) });
        if (scope === "new") setRegisterRevision((value) => value + 1);
      } else {
        setReviewFeedback({
          text: result.file ? "Preuzet je pregled spornih redova." : "Trenutno nema spornih redova za pregled.",
        });
      }
    } catch (error) {
      const update = kind === "import" ? setFeedback : setReviewFeedback;
      update({
        error: true,
        text: error instanceof ExportFailure ? error.message : "Veza trenutno nije dostupna. Proveri internet i pokušaj ponovo.",
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="admin-calculus-export" aria-labelledby={titleId}>
      <header>
        <h3 id={titleId}>Šifarnik artikala za Calculus</h3>
        <p>Izvorne šifre dobavljača se ne menjaju. Fajl za uvoz se preuzima bez spornih redova, koje možete pregledati u odvojenom fajlu.</p>
        {register && register.total > 0 && (
          <p className="admin-calculus-register-total" data-testid="calculus-register-total">
            Calculusu je do sada predato {countFormat.format(register.total)} {pluralSr(register.total, "šifra", "šifre", "šifara")}.
          </p>
        )}
      </header>
      {register?.automatic && (
        <ArticleImportControls key={String(register.automatic.enabled)} api={api} status={register.automatic}
          onChange={(automatic) => setRegister((current) => current && { ...current, automatic })} />
      )}
      <form onSubmit={(event) => { event.preventDefault(); void download("import"); }} aria-busy={Boolean(busy)}>
        <div className="admin-calculus-export-options">
          <fieldset disabled={Boolean(busy)} aria-describedby={scopeHelpId}>
            <legend>Šta preuzimam</legend>
            <label className="admin-calculus-choice">
              <input type="radio" name={`${groupId}-scope`} value="new" checked={scope === "new"}
                onChange={() => { setScope("new"); clearFeedback(); }} />
              <span><strong>Samo novi artikli</strong> — oni koji nisu bili ni u jednom ranijem fajlu</span>
            </label>
            <label className="admin-calculus-choice">
              <input type="radio" name={`${groupId}-scope`} value="all" checked={scope === "all"}
                onChange={() => { setScope("all"); clearFeedback(); }} />
              <span>Ceo šifarnik (za proveru; ne menja evidenciju preuzetih)</span>
            </label>
            <small id={scopeHelpId}>Novi artikli se pamte čim se fajl preuzme, pa se sledeći put ne ponavljaju.</small>
          </fieldset>
          <fieldset disabled={Boolean(busy)}>
            <legend>Artikli</legend>
            <label className="admin-calculus-export-supplier">
              <span>Dobavljač</span>
              <select value={supplier} onChange={(event) => {
                setSupplier(event.target.value as ExportSupplier);
                clearFeedback();
              }}>
                <option value="all">Svi dobavljači</option>
                {SUPPLIER_CATALOGS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          </fieldset>
          <fieldset disabled={Boolean(busy)}>
            <legend>Format</legend>
            <label className="admin-calculus-choice">
              <input type="radio" name={`${groupId}-format`} value="xls" checked={format === "xls"} onChange={() => setFormat("xls")} />
              <span>.xls (Excel 97-2003, kao primer iz Calculusa)</span>
            </label>
            <label className="admin-calculus-choice">
              <input type="radio" name={`${groupId}-format`} value="xlsx" checked={format === "xlsx"} onChange={() => setFormat("xlsx")} />
              <span>.xlsx</span>
            </label>
          </fieldset>
        </div>
        <div className="admin-calculus-actions">
          <button className="button button-dark" type="submit" disabled={Boolean(busy)}>
            {busy === "import"
              ? <LoaderCircle className="account-spin" size={16} aria-hidden="true" />
              : <Download size={16} aria-hidden="true" />}
            {busy === "import" ? "Priprema fajla…" : scope === "new" ? "Preuzmi nove artikle" : "Preuzmi ceo šifarnik"}
          </button>
          {busy === "import" && <small>Provera celog kataloga može da potraje i do minut.</small>}
        </div>
        {feedback && (
          <p className={feedback.error ? "admin-calculus-error" : "admin-calculus-mapping-note"} role={feedback.error ? "alert" : "status"}>
            {feedback.error ? <TriangleAlert size={17} aria-hidden="true" /> : <CircleCheck size={17} aria-hidden="true" />}
            {feedback.text}
          </p>
        )}
        {skipped > 0 && (
          <div className="admin-calculus-export-review">
            <div className="admin-calculus-actions">
              <button className="button button-light" type="button" disabled={Boolean(busy)}
                aria-describedby={reviewHelpId} onClick={() => void download("review")}>
                {busy === "review"
                  ? <LoaderCircle className="account-spin" size={16} aria-hidden="true" />
                  : <Download size={16} aria-hidden="true" />}
                {busy === "review" ? "Priprema pregleda…" : "Preuzmi sporne redove"}
              </button>
              <small id={reviewHelpId}>Poseban .xlsx za proveru. Ne uvozi se u Calculus.</small>
            </div>
            {reviewFeedback && (
              <p className={reviewFeedback.error ? "admin-calculus-error" : "admin-calculus-mapping-note"} role={reviewFeedback.error ? "alert" : "status"}>
                {reviewFeedback.text}
              </p>
            )}
          </div>
        )}
      </form>
      {register && register.batches.length > 0 && (
        <details className="admin-calculus-batches" data-testid="calculus-article-batches">
          <summary>Ranije preuzeti paketi ({register.batches.length})</summary>
          <ul>
            {register.batches.map((batch) => (
              <li key={batch.id}>
                <span>
                  <strong>{batchLabel(batch)}</strong>
                  <small>{countFormat.format(batch.rows)} {pluralSr(batch.rows, "artikal", "artikla", "artikala")}</small>
                </span>
                {batch.kind === "export" && (
                  <button className="button button-light" type="button" disabled={Boolean(busy)}
                    onClick={() => void downloadBatch(batch.id)}>
                    {busy === `batch-${batch.id}`
                      ? <LoaderCircle className="account-spin" size={15} aria-hidden="true" />
                      : <Download size={15} aria-hidden="true" />}
                    Preuzmi ponovo
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const mappingPath = "/api/admin/calculus/mappings";

function MappingEditor({ api }: { api: MappingApi }) {
  const titleId = useId();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState({ query: "" });
  const [results, setResults] = useState<MappingProduct[]>([]);
  const [selected, setSelected] = useState<MappingProduct | null>(null);
  const [articleCode, setArticleCode] = useState("");
  const [taxCode, setTaxCode] = useState("");
  const [searching, setSearching] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [feedback, setFeedback] = useState<{ error?: boolean; text: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ q: search.query });
    api<{ products: MappingProduct[] }>(mappingPath + "?" + params, { signal: controller.signal })
      .then(({ products }) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(products)) throw new Error("Rezultat pretrage nije dostupan. Pokušaj ponovo.");
        setResults(products);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFeedback({ error: true, text: error instanceof Error ? error.message : "Pretraga artikala trenutno nije dostupna." });
      })
      .finally(() => {
        if (!controller.signal.aborted) setSearching(false);
      });
    return () => controller.abort();
  }, [api, search]);

  function select(product: MappingProduct) {
    setSelected(product);
    setArticleCode(product.articleCode ?? "");
    setTaxCode(product.taxCode ?? "");
    setConfirmRemove(false);
    setFeedback(null);
  }

  function runSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || searching) return;
    setSelected(null);
    setResults([]);
    setFeedback(null);
    setSearching(true);
    setSearch({ query: query.trim() });
  }

  const changed = articleCode.trim() !== (selected?.articleCode ?? "") || taxCode.trim() !== (selected?.taxCode ?? "");
  const canSave = Boolean(changed && articleCode.trim() && taxCode.trim());

  async function changeMapping(remove: boolean) {
    if (!selected || saving || (!remove && !canSave)) return;
    setSaving(true);
    setFeedback(null);
    const body = remove
      ? { productId: selected.id }
      : { productId: selected.id, articleCode: articleCode.trim(), taxCode: taxCode.trim() };
    try {
      const { product } = await api<{ product: MappingProduct }>(mappingPath, {
        method: remove ? "DELETE" : "PUT",
        body: JSON.stringify(body),
      });
      setResults((previous) => previous.flatMap((item) => {
        if (item.id !== product.id) return [item];
        return remove && !search.query ? [] : [product];
      }));
      if (remove && !search.query) {
        setSelected(null);
        setConfirmRemove(false);
      } else {
        select(product);
      }
      setFeedback({ text: remove ? "Mapiranje je uklonjeno." : "Mapiranje je sačuvano." });
    } catch (error) {
      setFeedback({ error: true, text: error instanceof Error ? error.message : "Mapiranje trenutno nije sačuvano." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="admin-calculus-mapping" aria-labelledby={titleId}>
      <header>
        <h3 id={titleId}>Šifre artikala</h3>
        <p>Pronađi artikal sa sajta i upiši njegove potvrđene šifre iz Calculusa.</p>
      </header>
      <form className="admin-calculus-search" onSubmit={runSearch}>
        <label>
          Naziv, šifra ili ID artikla
          <input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={160} disabled={saving} />
        </label>
        <button className="button button-dark" type="submit" disabled={saving || searching}>
          <Search size={16} aria-hidden="true" /> Pretraži artikle
        </button>
      </form>

      <div className="admin-calculus-mapping-grid">
        {searching && <p className="admin-calculus-mapping-note" role="status">Učitavanje artikala…</p>}
        {!searching && results.length === 0 && !feedback?.error && (
          <p className="admin-calculus-mapping-note">{search.query ? "Nema artikala za taj upit." : "Ovde se prikazuju sačuvana mapiranja."}</p>
        )}
        {results.length > 0 && (
          <ul className="admin-calculus-mapping-list" aria-label={search.query ? "Pronađeni artikli" : "Sačuvana mapiranja"}>
            {results.map((product) => (
              <li key={product.id}>
                <button type="button" onClick={() => select(product)} aria-pressed={selected?.id === product.id} disabled={saving}>
                  <strong>{product.name}</strong>
                  <small>{product.sku ? `Šifra dobavljača ${product.sku} · ` : ""}ID artikla ${product.id}</small>
                  <small>{product.articleCode ? "Calculus " + product.articleCode : "Čeka šifru"}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
        {selected && (
          <form className="admin-calculus-mapping-form" aria-label="Mapiranje artikla" onSubmit={(event) => {
            event.preventDefault();
            void changeMapping(false);
          }}>
            <p><strong>{selected.name}</strong></p>
            <label>
              Šifra artikla u Calculusu
              <input
                value={articleCode}
                onChange={(event) => setArticleCode(event.target.value)}
                maxLength={120}
                disabled={saving}
                required
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
              />
            </label>
            <label>
              Poreska šifra u Calculusu
              <input
                value={taxCode}
                onChange={(event) => setTaxCode(event.target.value)}
                maxLength={120}
                disabled={saving}
                required
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
              />
            </label>
            <div className="admin-calculus-actions">
              <button className="button button-dark" type="submit" disabled={!canSave || saving || confirmRemove}>Sačuvaj mapiranje</button>
              {selected.articleCode && !confirmRemove && (
                <button className="admin-calculus-remove" type="button" onClick={() => setConfirmRemove(true)} disabled={saving}>Ukloni mapiranje</button>
              )}
            </div>
            {confirmRemove && (
              <div className="admin-calculus-remove-confirm">
                <p>Za naredne prenose može biti potrebna nova potvrđena šifra ovog artikla.</p>
                <button type="button" className="admin-calculus-remove" onClick={() => void changeMapping(true)} disabled={saving}>Potvrdi uklanjanje</button>
                <button type="button" className="admin-calculus-remove" onClick={() => setConfirmRemove(false)} disabled={saving}>Odustani</button>
              </div>
            )}
          </form>
        )}
      </div>
      {feedback && (
        <p className={feedback.error ? "admin-calculus-error" : "admin-calculus-mapping-note"} role={feedback.error ? "alert" : "status"}>
          {feedback.error ? <TriangleAlert size={17} aria-hidden="true" /> : <CircleCheck size={17} aria-hidden="true" />}
          {feedback.text}
        </p>
      )}
    </section>
  );
}

function AutomationControls({ enabled, automation, saving, blocked, onSave }: {
  enabled: boolean;
  automation: CalculusAutomation;
  saving: boolean;
  blocked: boolean;
  onSave: (enabled: boolean) => void;
}) {
  const titleId = useId();
  const savedTracking = automation.fiscalTrackingEnabled;
  const [tracking, setTracking] = useState(savedTracking);
  const locked = blocked || saving || (!enabled && !savedTracking);
  const unavailable = [
    { name: "Prijem robe i UKM", checked: automation.receiptsEnabled,
      reason: "Admin priprema stavke UKM čim evidentirate prijem. Upis u Calculus čeka potvrdu postupka i probu u testnoj firmi." },
    { name: "Pakovanje i otpremnica", checked: automation.packingEnabled,
      reason: "Posle pakovanja admin priprema robu za otpremnicu bez dostave. Upis u Calculus čeka potvrdu datuma i probu bez knjiženja." },
    { name: "Detalji isporuke u Calculusu", checked: automation.deliveryDetailsEnabled,
      reason: "Čeka potvrđeni šifarnik kurirskih službi i pravilo popunjavanja dostave." },
    { name: "Mejl kupcu o slanju", checked: automation.shipmentEmailEnabled,
      reason: "Čeka dogovor o dostavi fiskalnog računa i poruci kupcu." },
  ];
  return (
    <section className="admin-calculus-automation" aria-labelledby={titleId}>
      <h3 id={titleId}>Automatizacija isporuke</h3>
      <form className="admin-calculus-mode" onSubmit={(event) => {
        event.preventDefault();
        if (!locked && tracking !== savedTracking) onSave(tracking);
      }}>
        <label className="admin-calculus-toggle">
          <span>
            <strong>Praćenje fiskalizacije</strong>
            <small>Čita broj fiskalnog računa iz Calculusa. Posle pakovanja proverava i da li faktura već ima otpremnicu. Fiskalni račun izdaje se u kasi.</small>
          </span>
          <input type="checkbox" role="switch" aria-label="Praćenje fiskalizacije" checked={tracking}
            disabled={locked} onChange={(event) => setTracking(event.target.checked)} />
          <span className="admin-calculus-switch" aria-hidden="true" />
        </label>
        <div className="admin-calculus-actions">
          <button type="submit" className="button button-dark" disabled={locked || tracking === savedTracking}>
            {saving && <LoaderCircle size={16} className="account-spin" aria-hidden="true" />}
            {saving ? "Čuvanje…" : "Sačuvaj praćenje"}
          </button>
          <small>{savedTracking ? "Praćenje je uključeno." : "Praćenje je isključeno."}</small>
        </div>
      </form>
      <div className="admin-calculus-mode admin-calculus-unavailable-automation">
        {unavailable.map(({ name, checked, reason }) => (
          <label className="admin-calculus-toggle" key={name}>
            <span><strong>{name}</strong><small>{reason}</small></span>
            <input type="checkbox" role="switch" aria-label={name} checked={checked} disabled />
            <span className="admin-calculus-switch" aria-hidden="true" />
          </label>
        ))}
      </div>
    </section>
  );
}

function ServiceConnections() {
  const titleId = useId();
  return (
    <section className="admin-calculus-connections" aria-labelledby={titleId}>
      <h3 id={titleId}>Povezivanje servisa</h3>
      <div className="admin-calculus-connection-grid">
        <article>
          <header>
            <h4>Post Express</h4>
            <span className="admin-calculus-connection-status">Web Express</span>
          </header>
          <p>Na spakovanoj i fiskalizovanoj porudžbini otvorite „Pripremi adresnicu“. Unesite masu, proverite adresu, termin i račun za otkupninu. Zahtev se čuva u portalu Pošte, odakle se potvrđuje i štampa.</p>
          <p>Za automatsko praćenje potrebno je da Pošta aktivira WSP nalog. Status naloga prikazuje se uz pripremu adresnice.</p>
          <a href="https://webexpress.posta.rs/Pages/PERList.aspx" target="_blank" rel="noreferrer noopener">Pregled zahteva kod Pošte <span aria-hidden="true">↗</span></a>
          <a href="https://www.posta.rs/wsp-help/uvod/registracija-korisnika.aspx" target="_blank" rel="noreferrer noopener">WSP povezivanje <span aria-hidden="true">↗</span></a>
        </article>
        <article>
          <header>
            <h4>SEF – ulazne fakture</h4>
            <span className="admin-calculus-connection-status">Čeka dogovor</span>
          </header>
          <p>Prvo je potrebna potvrda da li ulazne e-fakture preuzima Calculus. Za direktno poređenje faktura i prijema potrebno je odobrenje knjigovođe i API pristup.</p>
          <a href="https://efaktura.gov.rs/tekst/382/uputstvo-za-povezivanje-na-sef-putem-api-a.php" target="_blank" rel="noreferrer noopener">Uputstvo SEF-a za povezivanje <span aria-hidden="true">↗</span></a>
        </article>
        <article>
          <header>
            <h4>Naplata otkupnine</h4>
            <span className="admin-calculus-connection-status">Čeka podatke za uparivanje</span>
          </header>
          <p>U Porudžbinama izaberite „Preuzmi otkupnine za usklađivanje“ za sve poslate i isporučene porudžbine za koje priliv otkupnine još nije evidentiran. Automatska potvrda priliva zahteva bankarski izvod i proverenu vezu između isplate kurira i porudžbine.</p>
        </article>
      </div>
    </section>
  );
}

export function AdminCalculusSettings({ enabled, settings, warehouse, saving, automationSaving = false,
  onSaveFiscalTracking, error, onSave, onOpenOrders, mappingApi }: Props) {
  const titleId = useId();
  const status = !enabled
    ? "Čeka aktivaciju"
    : !settings
      ? "Podešavanje nije dostupno"
      : settings.automaticEnabled
        ? "Automatski prenos"
        : "Ručni prenos";

  return (
    <section className="panel admin-calculus-settings" id="admin-calculus" aria-labelledby={titleId}>
      <header className="admin-calculus-header">
        <span className="admin-calculus-icon"><FileCheck2 size={24} aria-hidden="true" /></span>
        <div>
          <h2 id={titleId}>Calculus</h2>
          <p>Porudžbine ulaze u Calculus kao nacrt fakture, a odatle se fiskalizuju.</p>
        </div>
        <span className="admin-calculus-status" data-mode={enabled && settings?.automaticEnabled ? "automatic" : undefined} role="status">
          {status}
        </span>
      </header>

      {!enabled && (
        <p className="admin-calculus-notice">
          <Info size={17} aria-hidden="true" />
          <span>{settings?.automaticEnabled
            ? "Veza sa Calculusom trenutno nije dostupna. Automatski režim možete isključiti."
            : "Režim prenosa postaje dostupan posle povezivanja i probe sa Calculusom."}</span>
        </p>
      )}

      {enabled && warehouse !== undefined && (
        <p className={warehouse ? "admin-calculus-notice" : "admin-calculus-error"} role={warehouse ? undefined : "status"} data-testid="calculus-warehouse">
          {warehouse ? <Info size={17} aria-hidden="true" /> : <TriangleAlert size={17} aria-hidden="true" />}
          <span>{warehouse
            ? <>Magacin: <strong>{warehouse.name || warehouse.id} ({warehouse.code})</strong></>
            : "Šifra magacina u Calculusu trenutno nije potvrđena. Proverite vezu i osvežite pregled."}</span>
        </p>
      )}

      {settings && (settings.counts.cancelledDocuments ?? 0) > 0 && (
        <p className="admin-calculus-error" role="status" data-testid="calculus-cancelled-documents">
          <TriangleAlert size={17} aria-hidden="true" />
          {countFormat.format(settings.counts.cancelledDocuments ?? 0)} {pluralSr(settings.counts.cancelledDocuments ?? 0,
            "otkazana porudžbina još ima", "otkazane porudžbine još imaju", "otkazanih porudžbina još ima")} dokument
          u Calculusu koji nije mogao sam da se obriše. Za završene, proknjižene, fiskalizovane i povezane dokumente
          postupak storniranja dogovorite sa knjigovođom.
        </p>
      )}
      {settings && (
        <dl className="admin-calculus-metrics" aria-label="Stanje prenosa">
          {metrics.map(({ key, label, icon: Icon }) => (
            <div key={key} data-kind={key}>
              <dt><Icon size={16} aria-hidden="true" />{label}</dt>
              <dd>{countFormat.format(settings.counts[key])}</dd>
            </div>
          ))}
        </dl>
      )}

      <TransferModeForm
        key={String(settings?.automaticEnabled)}
        enabled={enabled}
        settings={settings}
        saving={saving || automationSaving}
        onSave={onSave}
      />
      {settings?.automation && onSaveFiscalTracking && (
        <AutomationControls key={String(settings.automation.fiscalTrackingEnabled)} enabled={enabled}
          automation={settings.automation} saving={automationSaving} blocked={saving} onSave={onSaveFiscalTracking} />
      )}
      <ServiceConnections />
      {error && <p className="admin-calculus-error" role="alert"><TriangleAlert size={17} aria-hidden="true" />{error}</p>}
      {mappingApi && <ArticleExport api={mappingApi} />}
      {mappingApi && <MappingEditor api={mappingApi} />}

      <footer className="admin-calculus-footer">
        <p>
          Artikal se u Calculusu prepoznaje po šifri dobavljača. Artikal koji nedostaje unosi se automatski ako je taj
          unos uključen; inače zaustavlja prenos uz poruku na porudžbini. Dostava ide kao usluga prevoza. U ručnom režimu nacrt se šalje iz
          pregleda porudžbine. Fiskalni račun izdaje se iz Calculusa.
        </p>
        {onOpenOrders && (
          <button type="button" className="admin-calculus-orders-link" onClick={onOpenOrders}>
            Otvori porudžbine <ArrowRight size={16} aria-hidden="true" />
          </button>
        )}
      </footer>
    </section>
  );
}
