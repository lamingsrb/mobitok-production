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

type ExportLine = { article: CatalogArticle; code: string; name: string };

export function planCalculusExport(articles: readonly CatalogArticle[]) {
  const groups = new Map<string, ExportLine[]>();
  const invalid: string[] = [];
  for (const article of articles) {
    const code = typeof article.supplier_sku === "string" ? article.supplier_sku : "";
    const name = cleanArticleName(article.name);
    const validCode = code === code.trim() && SUPPLIER_CODE.test(code);
    if (!name || !validCode) invalid.push(article.id);
    if (!validCode) continue;
    const key = conflictKey(code);
    const line = { article, code, name };
    const group = groups.get(key);
    if (group) group.push(line);
    else groups.set(key, [line]);
  }
  const lines = [...groups.values()].flatMap((group) => group.length === 1 && group[0].name ? group : []);
  lines.sort((a, b) => compareText(a.code, b.code));
  return {
    rows: lines.map(({ article, code, name }) => calculusArticleRow(article, code, name)),
    conflicts: [...groups.values()].filter((group) => group.length > 1),
    invalid,
    skipped: articles.length - lines.length,
  };
}

export function calculusArticleFileName(format: CalculusExportFormat, now = new Date(), supplier: ExportSupplier = "all") {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade" }).format(now);
  return `mobitok-calculus-artikli-${supplier === "all" ? "" : `${supplier}-`}${day}.${format}`;
}

function rowLimitMessage(format: CalculusExportFormat, articles: number) {
  return format === "xls"
    ? `Excel 97-2003 (.xls) prima najviše ${countFormat.format(XLS_MAX_ROWS)} redova, a ovaj izvoz ima ` +
      `${countFormat.format(articles + 1)} sa zaglavljem. Izaberite format .xlsx.`
    : `Excel (.xlsx) prima najviše ${countFormat.format(XLSX_MAX_ROWS)} redova, a ovaj izvoz ima ` +
      `${countFormat.format(articles + 1)} sa zaglavljem.`;
}

function conflictMessage(plan: ReturnType<typeof planCalculusExport>, supplier: ExportSupplier) {
  const parts = [`Izvoz je zaustavljen. Broj spornih redova je ${countFormat.format(plan.skipped)}.`];
  if (plan.conflicts.length) {
    const examples = plan.conflicts.slice(0, 3).map((group) => group.slice(0, 3).map(({ article, code }) => {
      const label = SUPPLIER_CATALOGS.find(({ id }) => id === article.supplier)?.label ?? "bez dobavljača";
      return `„${code}“ (${label})`;
    }).join(" i ")).join(" / ");
    parts.push(`Broj grupa sa istim ili sličnim šiframa je ${countFormat.format(plan.conflicts.length)}. Primeri obuhvataju ${examples}.`);
  }
  if (plan.invalid.length) parts.push(`Broj artikala bez ispravne šifre ili naziva je ${countFormat.format(plan.invalid.length)}.`);
  if (supplier === "all") parts.push("Izaberite jednog dobavljača ili preuzmite samo artikle sa ispravnom, jedinstvenom šifrom.");
  else parts.push("Možete preuzeti samo artikle sa ispravnom, jedinstvenom šifrom.");
  return parts.join(" ");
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

async function readVisibleIds(db: AdminClient, deadline: AbortSignal, supplier: ExportSupplier): Promise<string[]> {
  // Uzak upit (samo ID) kroz security-barrier pogled, kao u catalog-read.ts; podaci se dopunjuju po ID-u.
  const rows = await readPages<{ id: string }>("catalog", deadline, (after, signal) => {
    let query = db.from("catalog_visible_products").select("id").order("id").limit(PAGE_SIZE);
    if (supplier !== "all") query = query.eq("supplier", supplier);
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
export async function exportCalculusArticles({ supplier = "all", format, uniqueOnly = false, signal, now = new Date() }: {
  supplier?: ExportSupplier;
  format: CalculusExportFormat;
  uniqueOnly?: boolean;
  signal?: AbortSignal;
  now?: Date;
}): Promise<CalculusArticleExport> {
  const budget = AbortSignal.timeout(EXPORT_BUDGET_MS);
  const deadline = signal ? AbortSignal.any([signal, budget]) : budget;
  const db = getAdminClient();
  const ids = await readVisibleIds(db, deadline, supplier);
  const articles = await readArticles(db, ids, deadline);
  const selected = supplier === "all" ? articles : articles.filter((article) => article.supplier === supplier);
  const plan = planCalculusExport(selected);
  if (plan.skipped && !uniqueOnly) throw new HttpError(409, conflictMessage(plan, supplier));
  const fileName = calculusArticleFileName(format, now, supplier);
  const contentType = CALCULUS_EXPORT_CONTENT_TYPES[format];
  const rows = plan.rows.length;
  if (!rows) return { file: null, rows, skipped: plan.skipped, fileName, contentType };
  if (rows + 1 > (format === "xls" ? XLS_MAX_ROWS : XLSX_MAX_ROWS)) throw new HttpError(422, rowLimitMessage(format, rows));
  const table: SheetTable = { sheetName: CALCULUS_SHEET_NAME, columns: CALCULUS_ARTICLE_COLUMNS, rows: plan.rows };
  const file = format === "xls" ? buildXls(table) : buildXlsx(table, { modified: now });
  return { file, rows, skipped: plan.skipped, fileName, contentType };
}
