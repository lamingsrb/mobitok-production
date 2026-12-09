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

export function calculusArticleFileName(format: CalculusExportFormat, now = new Date(), supplier: ExportSupplier = "all", kind: CalculusExportKind = "import") {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade" }).format(now);
  const prefix = kind === "review" ? "sporni-redovi" : "artikli";
  return `mobitok-calculus-${prefix}-${supplier === "all" ? "" : `${supplier}-`}${day}.${format}`;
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
};

/** Pravi fajl sa dobavljačkim šiframa iz vidljivog kataloga, bez izmene šifarnika. */
export async function exportCalculusArticles({ supplier = "all", format: requestedFormat, kind = "import", signal, now = new Date() }: {
  supplier?: ExportSupplier;
  format: CalculusExportFormat;
  kind?: CalculusExportKind;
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
  const table: SheetTable = kind === "review"
    ? { sheetName: "Sporne šifre", columns: REVIEW_COLUMNS, rows: plan.reviewRows }
    : { sheetName: CALCULUS_SHEET_NAME, columns: CALCULUS_ARTICLE_COLUMNS, rows: plan.rows };
  const fileName = calculusArticleFileName(format, now, supplier, kind);
  const contentType = CALCULUS_EXPORT_CONTENT_TYPES[format];
  const rows = plan.rows.length;
  if (!table.rows.length) return { file: null, rows, skipped: plan.skipped, fileName, contentType };
  if (table.rows.length + 1 > (format === "xls" ? XLS_MAX_ROWS : XLSX_MAX_ROWS))
    throw new HttpError(422, rowLimitMessage(format, table.rows.length));
  const file = format === "xls" ? buildXls(table) : buildXlsx(table, { modified: now });
  return { file, rows, skipped: plan.skipped, fileName, contentType };
}
