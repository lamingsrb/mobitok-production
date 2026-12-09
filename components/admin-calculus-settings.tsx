"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { ArrowRight, CircleCheck, Clock3, Download, FileCheck2, Info, LoaderCircle, Search, TriangleAlert } from "lucide-react";
import { requestWithDeadline } from "@/lib/request-deadline";
import { SUPPLIER_CATALOGS, type SupplierCatalog } from "@/lib/supplier-source-types";
import { getClient } from "@/lib/supabase-browser";
import "./admin-calculus-settings.css";

export type CalculusTransferSettings = {
  automaticEnabled: boolean;
  counts: { pending: number; review: number; exported: number };
  updatedAt: string | null;
};

type Props = {
  enabled: boolean;
  settings: CalculusTransferSettings | null;
  saving: boolean;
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
          <small id={helpId}>Kada odgovarajuća porudžbina pređe u status „U obradi“, sajt je stavlja u red za prenos.</small>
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
type ExportResult = { rows: number; skipped: number; file: Blob | null; name: string };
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
function requestArticleList(supplier: ExportSupplier, format: ExportFormat, kind: ExportKind) {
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
      body: JSON.stringify({ supplier, format, ...(kind === "review" && { kind }) }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new ExportFailure(
        typeof payload.error === "string" ? payload.error : "Šifarnik trenutno nije preuzet. Pokušaj ponovo.",
      );
    }
    const rows = Number(response.headers.get("X-Export-Rows")) || 0;
    const skipped = Number(response.headers.get("X-Export-Skipped-Rows")) || 0;
    if (response.status === 204) return { rows, skipped, file: null, name: "" };
    const file = await response.blob();
    return { rows, skipped, file, name: exportFileName(response.headers.get("Content-Disposition"), format, kind) };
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

function ArticleExport() {
  const titleId = useId();
  const groupId = useId();
  const reviewHelpId = useId();
  const [supplier, setSupplier] = useState<ExportSupplier>("all");
  const [format, setFormat] = useState<ExportFormat>("xls");
  const [busy, setBusy] = useState<ExportKind | null>(null);
  const [feedback, setFeedback] = useState<ExportFeedback | null>(null);
  const [reviewFeedback, setReviewFeedback] = useState<ExportFeedback | null>(null);
  const [skipped, setSkipped] = useState(0);

  function clearFeedback() {
    setFeedback(null);
    setReviewFeedback(null);
    setSkipped(0);
  }

  async function download(kind: ExportKind) {
    if (busy) return;
    setBusy(kind);
    if (kind === "import") clearFeedback();
    else setReviewFeedback(null);
    try {
      const result = await requestArticleList(supplier, kind === "review" ? "xlsx" : format, kind);
      if (result.file) saveFile(result.file, result.name);
      if (kind === "import") {
        setSkipped(result.skipped);
        setFeedback({ text: exportSummary(result) });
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
      </header>
      <form onSubmit={(event) => { event.preventDefault(); void download("import"); }} aria-busy={Boolean(busy)}>
        <div className="admin-calculus-export-options">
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
            {busy === "import" ? "Priprema fajla…" : "Preuzmi šifarnik"}
          </button>
          {busy === "import" && <small>Za ceo katalog priprema može da potraje i do minut.</small>}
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

export function AdminCalculusSettings({ enabled, settings, saving, error, onSave, onOpenOrders, mappingApi }: Props) {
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
          <p>Prenos porudžbina u nacrt za obradu u kasi.</p>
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
        saving={saving}
        onSave={onSave}
      />
      {error && <p className="admin-calculus-error" role="alert"><TriangleAlert size={17} aria-hidden="true" />{error}</p>}
      {mappingApi && <ArticleExport />}
      {mappingApi && <MappingEditor api={mappingApi} />}

      <footer className="admin-calculus-footer">
        <p>
          Prenos je dostupan za porudžbine pouzećem bez popusta, sa potvrđenim šiframa artikala i iznosom dostave.
          U ručnom režimu nacrt se šalje iz pregleda porudžbine. Fiskalni račun izdaje se u Calculus kasi.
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
