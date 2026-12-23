import { getAdminClient, HttpError } from "./supabase";
import { SUPPLIER_CATALOGS, type SupplierCatalog } from "../supplier-source-types";
import {
  buildXls,
  buildXlsx,
  XLS_MAX_ROWS,
  XLSX_MAX_ROWS,
  type SheetCell,
  type SheetColumn,
  type SheetTable,
} from "./spreadsheet-export";

// Šifarnik artikala za uvoz u Calculus (zahtev knjigovođe 01-02.12.2026, primer
// Feedback_loop/2026-12-02/files/Konacno.xls, list "Konacno"). Od 03.12. šifra u
// fajlu je izvorna šifra dobavljača. Potvrđene šifre za prenos porudžbina su zasebne.

export type CalculusExportFormat = "xls" | "xlsx";
export type CalculusExportKind = "import" | "review";
type ExportSupplier = "all" | SupplierCatalog;
export type CatalogArticle = {
  id: string;
  name: unknown;
  supplier: string | null;
  supplier_sku: unknown;
  barkod?: unknown;
  ean?: unknown;
};

export const DEFAULT_TAX_CODE = "PDV20";
export const ARTICLE_UNIT = "kom";
export const CALCULUS_SHEET_NAME = "Konacno";
/** Kolone i nazivi tačno kao u primeru iz Calculusa (uključujući "Kotrolni broj"). */
export const CALCULUS_ARTICLE_COLUMNS: readonly SheetColumn[] = [
  { header: "Šifra artikla", width: 11 },
  { header: "Naziv artikla", width: 85 },
  { header: "Jedinica mere", width: 13.43 },
  { header: "Tarifa", width: 9.14 },
  { header: "Barkod", width: 16 },
  { header: "Količina", width: 9.14 },
  { header: "Nabavna cena", width: 13.43 },
  { header: "VP Cena", width: 9.14 },
  { header: "MP Cena", width: 9.14 },
  { header: "Naziv u kasi", width: 85 },
  { header: "Kotrolni broj", width: 12.14 },
  { header: "Barkod stavke", width: 13.43 },
];
const REVIEW_COLUMNS: readonly SheetColumn[] = [
  { header: "Šifra dobavljača", width: 23 },
  { header: "Dobavljač", width: 19 },
  { header: "Naziv artikla", width: 85 },
  { header: "Razlog", width: 45 },
  { header: "Grupa", width: 24 },
  { header: "ID artikla", width: 29 },
];
export const CALCULUS_EXPORT_CONTENT_TYPES: Readonly<Record<CalculusExportFormat, string>> = {
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const BARCODE = /^\d{8,14}$/;
const SUPPLIER_CODE = /^[^\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]{1,120}$/u;
const countFormat = new Intl.NumberFormat("sr-Latn-RS");
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Naziv bez kontrolnih i nevidljivih znakova, sa jednim razmakom između reči. */
export function cleanArticleName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]/gu, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

/** Barkod iz specifikacije (Barkod, pa EAN), samo ako ima 8-14 cifara. */
export function articleBarcode(article: Pick<CatalogArticle, "barkod" | "ean">): string | null {
  for (const value of [article.barkod, article.ean]) {
    const text = typeof value === "string"
      ? value.trim()
      : typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "";
    if (BARCODE.test(text)) return text;
  }
  return null;
}

/** Jedan red fajla; cene i količina ostaju prazne (prodavnica je u pripremi). */
function calculusArticleRow(article: CatalogArticle, code: string, name: string): SheetCell[] {
  return [code, name, ARTICLE_UNIT, DEFAULT_TAX_CODE, articleBarcode(article), null, null, null, null, name, null, null];
}

function conflictKey(code: string) {
  // Importer može da zanemari veličinu slova ili da pretvori tekst u broj.
  return /^\d+$/.test(code) ? code.replace(/^0+(?=\d)/, "") : code.toUpperCase();
}

type ExportLine = { article: CatalogArticle; code: string; name: string; key: string | null };

function printableIssueValue(value: string): string {
  return value.slice(0, 1024).replace(/[\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]/gu, (character) =>
    "U+" + character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0"),
  );
}

export function planCalculusExport(articles: readonly CatalogArticle[], supplier: ExportSupplier = "all") {
  const groups = new Map<string, ExportLine[]>();
  const candidates = articles.map((article) => {
    const code = typeof article.supplier_sku === "string" ? article.supplier_sku : "";
    const name = cleanArticleName(article.name);
    const key = code === code.trim() && SUPPLIER_CODE.test(code) ? conflictKey(code) : null;
    const line = { article, code, name, key };
    if (key !== null) {
      const group = groups.get(key);
      if (group) group.push(line);
      else groups.set(key, [line]);
    }
    return line;
  });

  // Supplier files may be imported into the same Calculus master. Check the
  // entire visible catalog before filtering rows, so changing the supplier
  // cannot reintroduce a disputed code into a separate import file.
  const selected = candidates.filter(({ article }) => supplier === "all" || article.supplier === supplier);
  const lines: ExportLine[] = [];
  const issues: Array<{ line: ExportLine; reasons: string[]; group: string | null }> = [];
  for (const line of selected) {
    const reasons: string[] = [];
    const duplicated = line.key !== null && (groups.get(line.key)?.length ?? 0) > 1;
    if (line.key === null) reasons.push("Nedostaje ili nije ispravna šifra");
    if (!line.name) reasons.push("Nedostaje ispravan naziv");
    if (duplicated) reasons.push("Ista ili slična šifra drugog artikla");
    if (reasons.length) issues.push({ line, reasons, group: duplicated ? line.key : null });
    else lines.push(line);
  }
  lines.sort((a, b) => compareText(a.code, b.code));
  issues.sort((a, b) => compareText(a.group ?? "", b.group ?? "") ||
    compareText(a.line.code, b.line.code) || compareText(a.line.article.id, b.line.article.id));
  return {
    rows: lines.map(({ article, code, name }) => calculusArticleRow(article, code, name)),
    conflicts: [...groups.values()].filter((group) => group.length > 1),
    invalid: selected.filter(({ key, name }) => key === null || !name).map(({ article }) => article.id),
    reviewRows: issues.map(({ line, reasons, group }): SheetCell[] => [
      printableIssueValue(line.code) || null,
      SUPPLIER_CATALOGS.find(({ id }) => id === line.article.supplier)?.label ?? "Bez dobavljača",
      line.name || null,
      reasons.join(" / "),
      group,
      printableIssueValue(line.article.id),
    ]),
    skipped: issues.length,
  };
}

export function calculusArticleFileName(
  format: CalculusExportFormat, now = new Date(), supplier: ExportSupplier = "all", kind: CalculusExportKind = "import",
  batch: number | null = null,
) {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade" }).format(now);
  const prefix = kind === "review" ? "sporni-redovi" : batch !== null ? "artikli-novi" : "artikli";
  const suffix = kind !== "review" && batch !== null ? `-paket-${batch}` : "";
  return `mobitok-calculus-${prefix}-${supplier === "all" ? "" : `${supplier}-`}${day}${suffix}.${format}`;
}

function rowLimitMessage(format: CalculusExportFormat, articles: number) {
  return format === "xls"
    ? `Excel 97-2003 (.xls) prima najviše ${countFormat.format(XLS_MAX_ROWS)} redova, a ovaj izvoz ima ` +
      `${countFormat.format(articles + 1)} sa zaglavljem. Izaberite format .xlsx.`
    : `Excel (.xlsx) prima najviše ${countFormat.format(XLSX_MAX_ROWS)} redova, a ovaj izvoz ima ` +
      `${countFormat.format(articles + 1)} sa zaglavljem.`;
}

// ---------------------------------------------------------------------------
// Čitanje preko PostgREST-a

type AdminClient = ReturnType<typeof getAdminClient>;
type DbError = { code?: string; message?: string };
type DbPage<T> = PromiseLike<{ data: T[] | null; error: DbError | null }>;

const PAGE_SIZE = 1000; // PostgREST vraća najviše 1000 redova po upitu
const MAX_PAGES = 1000;
const ARTICLE_BATCH = 250;
const ARTICLE_BATCH_URL_BUDGET = 5000;
const ARTICLE_PARALLEL = 4;
const REQUEST_TIMEOUT_MS = 20_000;
const EXPORT_BUDGET_MS = 270_000;
const unavailable = "Šifarnik artikala za Calculus trenutno nije dostupan. Pokušajte ponovo.";

function failure(step: string, error: DbError | null): never {
  console.error("calculus-articles", step, error?.code ?? "", error?.message ?? "");
  throw new HttpError(503, unavailable);
}

function requestSignal(deadline: AbortSignal) {
  return AbortSignal.any([deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
}

/** Čita stranice po rastućem ključu (keyset) dok upit ne vrati praznu stranicu. */
async function readPages<T>(
  step: string,
  deadline: AbortSignal,
  page: (after: string | null, signal: AbortSignal) => DbPage<T>,
  key: (row: T) => string,
): Promise<T[]> {
  const rows: T[] = [];
  let after: string | null = null;
  for (let count = 0; count < MAX_PAGES; count++) {
    if (deadline.aborted) failure(step, { message: "deadline" });
    const { data, error } = await page(after, requestSignal(deadline));
    if (error) failure(step, error);
    if (!data?.length) return rows;
    const last = key(data[data.length - 1]);
    if (last === after) failure(step, { message: "cursor did not advance" });
    for (const row of data) rows.push(row);
    after = last;
  }
  return failure(step, { message: "too many pages" });
}

async function readVisibleIds(db: AdminClient, deadline: AbortSignal): Promise<string[]> {
  // Uzak upit (samo ID) kroz security-barrier pogled, kao u catalog-read.ts; podaci se dopunjuju po ID-u.
  const rows = await readPages<{ id: string }>("catalog", deadline, (after, signal) => {
    let query = db.from("catalog_visible_products").select("id").order("id").limit(PAGE_SIZE);
    if (after !== null) query = query.gt("id", after);
    return query.abortSignal(signal);
  }, (row) => row.id);
  return rows.map((row) => row.id);
}

function idBatches(ids: readonly string[]) {
  const batches: string[][] = [];
  let batch: string[] = [];
  let length = 0;
  for (const id of ids) {
    const cost = encodeURIComponent(id).length + 5;
    if (batch.length && (batch.length >= ARTICLE_BATCH || length + cost > ARTICLE_BATCH_URL_BUDGET)) {
      batches.push(batch);
      batch = [];
      length = 0;
    }
    batch.push(id);
    length += cost;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

async function readArticles(db: AdminClient, ids: readonly string[], deadline: AbortSignal): Promise<CatalogArticle[]> {
  const batches = idBatches(ids);
  const found = new Map<string, CatalogArticle>();
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < batches.length) {
      const batch = batches[next++];
      const { data, error } = await db.from("catalog_visible_products")
        .select("id,name,supplier,supplier_sku,barkod:specs->>Barkod,ean:specs->>EAN")
        .in("id", batch).limit(batch.length)
        .abortSignal(requestSignal(deadline));
      if (error) {
        failed = true;
        failure("articles", error);
      }
      for (const row of (data ?? []) as CatalogArticle[]) found.set(row.id, row);
    }
  };
  await Promise.all(Array.from({ length: Math.min(ARTICLE_PARALLEL, batches.length) }, worker));
  // Artikal sakriven između dva upita ne ulazi u izvoz.
  return ids.flatMap((id) => found.get(id) ?? []);
}

export type CalculusArticleExport = {
  file: Uint8Array<ArrayBuffer> | null;
  rows: number;
  skipped: number;
  fileName: string;
  contentType: string;
  /** Broj paketa novih artikala; null za ceo šifarnik i pregled spornih redova. */
  batch: number | null;
  /** Artikli iz paketa koji u međuvremenu više nisu vidljivi (ponovno preuzimanje). */
  missing: number;
};

/** "all" = ceo šifarnik (ne beleži se), "new" = samo šifre koje nikad nisu bile u
 * preuzetom paketu ili početnom preseku (beleži se), broj = ponovo isti paket. */
export type CalculusExportScope = "all" | "new" | { batch: number };

const REGISTER_PAGE = 20;
const registerUnavailable = "Evidencija preuzetih artikala trenutno nije dostupna. Pokušajte ponovo.";

/** Sve šifre koje su već predate Calculusu (početni presek + svi paketi). */
async function readRegisteredCodes(db: AdminClient, deadline: AbortSignal) {
  const batches = await readPages<{ id: number; codes: string[] }>("register", deadline, (after, signal) => {
    let query = db.from("calculus_article_export_batches").select("id,codes").order("id").limit(REGISTER_PAGE);
    if (after !== null) query = query.gt("id", Number(after));
    return query.abortSignal(signal);
  }, (row) => String(row.id));
  const codes = new Set<string>();
  for (const batch of batches) for (const code of batch.codes) codes.add(code);
  // Articles the shop already entered or found in Calculus (calculus-article-import.ts).
  const entered = await readPages<{ code: string }>("imports", deadline, (after, signal) => {
    let query = db.from("calculus_article_imports").select("code").eq("state", "done").order("code").limit(PAGE_SIZE);
    if (after !== null) query = query.gt("code", after);
    return query.abortSignal(signal);
  }, (row) => row.code);
  for (const { code } of entered) codes.add(code);
  return codes;
}

async function recordNewCodes(db: AdminClient, actor: string, supplier: ExportSupplier, codes: string[], deadline: AbortSignal) {
  const { data, error } = await db.rpc("admin_record_calculus_article_export", {
    p_actor_id: actor, p_supplier: supplier, p_codes: codes,
  }).abortSignal(requestSignal(deadline));
  if (error?.message?.includes("CALCULUS_ADMIN_REQUIRED")) throw new HttpError(403, "Potreban je administratorski pristup.");
  if (error || !data || typeof data !== "object") {
    console.error("calculus-articles", "record", error?.code ?? "", error?.message ?? "");
    throw new HttpError(503, registerUnavailable);
  }
  const result = data as { batch: number | null; codes: unknown };
  if (!Array.isArray(result.codes) || (result.batch !== null && !Number.isInteger(result.batch)))
    throw new HttpError(503, registerUnavailable);
  return { batch: result.batch, codes: new Set(result.codes.filter((code): code is string => typeof code === "string")) };
}

async function readBatch(db: AdminClient, batch: number, deadline: AbortSignal) {
  const { data, error } = await db.from("calculus_article_export_batches").select("id,codes").eq("id", batch)
    .abortSignal(requestSignal(deadline)).maybeSingle();
  if (error) failure("batch", error);
  if (!data) throw new HttpError(404, "Taj paket artikala ne postoji.");
  return new Set<string>(data.codes as string[]);
}

export type CalculusArticleBatch = {
  id: number; kind: "baseline" | "export"; supplier: string; rows: number; note: string | null; createdAt: string;
};

/** Poslednji paketi i ukupan broj šifara predatih Calculusu (bez samih šifara). */
export async function listCalculusArticleBatches(limit = 8) {
  const db = getAdminClient(AbortSignal.timeout(6000));
  const [{ data, error }, totals] = await Promise.all([
    db.from("calculus_article_export_batches").select("id,kind,supplier,row_count,note,created_at")
      .order("id", { ascending: false }).limit(limit),
    db.from("calculus_article_export_batches").select("row_count"),
  ]);
  if (error || totals.error) throw new HttpError(503, registerUnavailable);
  return {
    total: (totals.data ?? []).reduce((sum, row) => sum + Number(row.row_count ?? 0), 0),
    batches: (data ?? []).map((row): CalculusArticleBatch => ({
      id: row.id, kind: row.kind, supplier: row.supplier, rows: row.row_count, note: row.note, createdAt: row.created_at,
    })),
  };
}

/** Pravi fajl sa dobavljačkim šiframa iz vidljivog kataloga. Šifarnik se ne menja;
 * samo izvoz novih artikala upisuje predate šifre u evidenciju paketa. */
export async function exportCalculusArticles({
  supplier = "all", format: requestedFormat, kind = "import", scope, actor, signal, now = new Date(),
}: {
  supplier?: ExportSupplier;
  format: CalculusExportFormat;
  kind?: CalculusExportKind;
  scope?: CalculusExportScope;
  actor?: string;
  signal?: AbortSignal;
  now?: Date;
}): Promise<CalculusArticleExport> {
  const budget = AbortSignal.timeout(EXPORT_BUDGET_MS);
  const deadline = signal ? AbortSignal.any([signal, budget]) : budget;
  const db = getAdminClient();
  const ids = await readVisibleIds(db, deadline);
  const articles = await readArticles(db, ids, deadline);
  const plan = planCalculusExport(articles, supplier);
  const format = kind === "review" ? "xlsx" : requestedFormat;
  let rows = plan.rows;
  let batch: number | null = null;
  let missing = 0;
  if (kind === "import" && scope === "new") {
    if (!actor) throw new HttpError(403, "Potreban je administratorski pristup.");
    const registered = await readRegisteredCodes(db, deadline);
    const candidates = rows.map((row) => String(row[0])).filter((code) => !registered.has(code));
    if (candidates.length) {
      // Baza ponovo proverava pod zaključavanjem: dva istovremena preuzimanja ne dele istu šifru.
      const recorded = await recordNewCodes(db, actor, supplier, candidates, deadline);
      batch = recorded.batch;
      rows = rows.filter((row) => recorded.codes.has(String(row[0])));
    } else {
      rows = [];
    }
  } else if (kind === "import" && typeof scope === "object") {
    const codes = await readBatch(db, scope.batch, deadline);
    batch = scope.batch;
    rows = rows.filter((row) => codes.has(String(row[0])));
    missing = Math.max(0, codes.size - rows.length);
  }
  const table: SheetTable = kind === "review"
    ? { sheetName: "Sporne šifre", columns: REVIEW_COLUMNS, rows: plan.reviewRows }
    : { sheetName: CALCULUS_SHEET_NAME, columns: CALCULUS_ARTICLE_COLUMNS, rows };
  const fileName = calculusArticleFileName(format, now, supplier, kind, batch);
  const contentType = CALCULUS_EXPORT_CONTENT_TYPES[format];
  const skipped = plan.skipped;
  if (!table.rows.length) return { file: null, rows: rows.length, skipped, fileName, contentType, batch, missing };
  if (table.rows.length + 1 > (format === "xls" ? XLS_MAX_ROWS : XLSX_MAX_ROWS))
    throw new HttpError(422, rowLimitMessage(format, table.rows.length));
  const file = format === "xls" ? buildXls(table) : buildXlsx(table, { modified: now });
  return { file, rows: rows.length, skipped, fileName, contentType, batch, missing };
}
