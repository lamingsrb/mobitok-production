import { getAdminClient, HttpError } from "./supabase";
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
// Feedback_loop/2026-12-02/files/Konacno.xls, list "Konacno"). Šifre se čuvaju u
// public.calculus_article_mappings, istoj tabeli koju koristi prenos porudžbina.

export type CalculusExportMode = "all" | "new";
export type CalculusExportFormat = "xls" | "xlsx";
export type ArticleCode = { code: string; tax: string };
export type StoredArticleMapping = { product_id: string; article_code: string; tax_code: string };
export type CatalogArticle = { id: string; name: unknown; barkod?: unknown; ean?: unknown };
export type CodeConflict = { code: string; productIds: string[] };

export const FIRST_ARTICLE_CODE = 100_001;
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

const NUMERIC_CODE = /^\d{1,15}$/;
const BARCODE = /^\d{8,14}$/;
const LAST_GENERATED_CODE = 999_999_999_999_999;
const LEGACY_FIELD = /^[^\u0000-\u001f\u007f\uFFFE\uFFFF]{1,120}$/u;
const countFormat = new Intl.NumberFormat("sr-Latn-RS");
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Brojčana vrednost šifre koja u fajl ide kao broj (samo cifre, najviše 15), inače null. */
export function numericArticleCode(code: string): number | null {
  return NUMERIC_CODE.test(code) ? Number(code) : null;
}

/** Vrednost ćelije "Šifra artikla": broj za brojčanu šifru, inače tekst šifre. */
export function articleCodeCell(code: string): number | string {
  return numericArticleCode(code) ?? code;
}

/**
 * Šifre za vidljive artikle bez šifre. Postojeća šifra (u bazi ili u ranijem serverskom
 * podešavanju) uvek ostaje. Nove šifre počinju od 100001, a dalje od najveće postojeće
 * brojčane šifre + 1; dodela ide rastućim ID-em artikla, pa isti podaci uvek daju iste šifre.
 */
export function assignArticleCodes(
  productIds: Iterable<string>,
  stored: Iterable<StoredArticleMapping>,
  legacy: ReadonlyMap<string, ArticleCode> = new Map(),
  { start = FIRST_ARTICLE_CODE, taxCode = DEFAULT_TAX_CODE }: { start?: number; taxCode?: string } = {},
): StoredArticleMapping[] {
  const mapped = new Set<string>();
  let highest = 0;
  const consider = (code: string) => {
    const value = numericArticleCode(code);
    if (value !== null && value > highest) highest = value;
  };
  for (const row of stored) {
    mapped.add(row.product_id);
    consider(row.article_code);
  }
  for (const [productId, entry] of legacy) {
    mapped.add(productId);
    consider(entry.code);
  }
  const missing = [...new Set(productIds)].filter((id) => !mapped.has(id)).sort(compareText);
  let next = Math.max(start, highest + 1);
  if (missing.length && next + missing.length - 1 > LAST_GENERATED_CODE)
    throw new HttpError(409, "Nema više slobodnih brojčanih šifara do 15 cifara. Proverite šifre u odeljku „Šifre artikala“.");
  return missing.map((product_id) => ({ product_id, article_code: String(next++), tax_code: taxCode }));
}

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
export function calculusArticleRow(article: CatalogArticle, code: ArticleCode): SheetCell[] {
  const name = cleanArticleName(article.name) || cleanArticleName(article.id);
  return [articleCodeCell(code.code), name, ARTICLE_UNIT, code.tax, articleBarcode(article), null, null, null, null, name, null, null];
}

function conflictKey(code: string) {
  const numeric = numericArticleCode(code);
  // Calculus poredi šifre bez obzira na velika i mala slova; 0100002 i 100002 su isti broj.
  return numeric === null ? `t:${code.toUpperCase()}` : `n:${numeric}`;
}

/** Šifre koje koristi više različitih artikala; sa `exported` samo one koje dotiču izvezene artikle. */
export function findCodeConflicts(
  entries: Iterable<{ productId: string; code: string }>,
  exported?: ReadonlySet<string>,
): CodeConflict[] {
  const groups = new Map<string, { code: string; productIds: Set<string> }>();
  for (const { productId, code } of entries) {
    const key = conflictKey(code);
    const group = groups.get(key);
    if (group) group.productIds.add(productId);
    else groups.set(key, { code, productIds: new Set([productId]) });
  }
  return [...groups.values()]
    .filter(({ productIds }) => productIds.size > 1 && (!exported || [...productIds].some((id) => exported.has(id))))
    .map(({ code, productIds }) => ({ code, productIds: [...productIds].sort(compareText) }))
    .sort((a, b) => compareText(a.productIds[0], b.productIds[0]));
}

type ExportLine = { id: string; code: string; numeric: number | null; row: SheetCell[] };

/** Brojčane šifre rastuće, pa tekstualne; isti ključ razdvaja ID artikla. */
function compareLines(a: ExportLine, b: ExportLine) {
  if (a.numeric !== null && b.numeric !== null && a.numeric !== b.numeric) return a.numeric - b.numeric;
  if ((a.numeric === null) !== (b.numeric === null)) return a.numeric === null ? 1 : -1;
  return (a.numeric === null ? compareText(a.code, b.code) : 0) || compareText(a.id, b.id);
}

/** Šifra koju koristi i prenos porudžbina: unos u bazi, inače ranije serversko podešavanje. */
function articleCodes(stored: Iterable<StoredArticleMapping>, legacy: ReadonlyMap<string, ArticleCode>) {
  const codes = new Map<string, ArticleCode>(legacy);
  for (const row of stored) codes.set(row.product_id, { code: row.article_code, tax: row.tax_code });
  return codes;
}

function articleConflicts(
  articles: readonly CatalogArticle[],
  codes: ReadonlyMap<string, ArticleCode>,
  exported: ReadonlySet<string>,
) {
  return findCodeConflicts(articles.flatMap((article) => {
    const code = codes.get(article.id);
    return code ? [{ productId: article.id, code: code.code }] : [];
  }), exported);
}

/** Redovi fajla iz sačuvanih šifara: "all" je ceo vidljiv katalog, "new" samo artikli sa šifrom iz ovog izvoza. */
export function planCalculusExport({ mode, articles, stored, legacy = new Map(), newIds }: {
  mode: CalculusExportMode;
  articles: readonly CatalogArticle[];
  stored: Iterable<StoredArticleMapping>;
  legacy?: ReadonlyMap<string, ArticleCode>;
  newIds: ReadonlySet<string>;
}) {
  const codes = articleCodes(stored, legacy);
  const visible = [...new Map(articles.map((article) => [article.id, article])).values()];
  const exported = mode === "all" ? visible : visible.filter((article) => newIds.has(article.id));
  const conflicts = articleConflicts(visible, codes, new Set(exported.map((article) => article.id)));
  const missing: string[] = [];
  const lines: ExportLine[] = [];
  for (const article of exported) {
    const code = codes.get(article.id);
    if (!code) missing.push(article.id);
    else lines.push({ id: article.id, code: code.code, numeric: numericArticleCode(code.code), row: calculusArticleRow(article, code) });
  }
  lines.sort(compareLines);
  const newCodes = visible.filter((article) => newIds.has(article.id) && codes.has(article.id)).length;
  return { rows: lines.map((line) => line.row), newCodes, conflicts, missing };
}

/** Šifre iz ranijeg serverskog podešavanja CALCULUS_DRAFT_SETTINGS.products; prenos ih koristi kada baza nema šifru. */
export function legacyArticleCodes(env: Readonly<Record<string, string | undefined>> = process.env) {
  const codes = new Map<string, ArticleCode>();
  let settings: unknown;
  try {
    settings = JSON.parse(env.CALCULUS_DRAFT_SETTINGS ?? "");
  } catch {
    return codes;
  }
  const products = settings && typeof settings === "object" ? (settings as { products?: unknown }).products : undefined;
  if (!products || typeof products !== "object" || Array.isArray(products)) return codes;
  for (const [productId, entry] of Object.entries(products)) {
    if (!entry || typeof entry !== "object") continue;
    const { code, tax } = entry as { code?: unknown; tax?: unknown };
    const articleCode = typeof code === "string" ? code.trim() : "";
    const taxCode = typeof tax === "string" ? tax.trim() : "";
    if (LEGACY_FIELD.test(articleCode) && LEGACY_FIELD.test(taxCode)) codes.set(productId, { code: articleCode, tax: taxCode });
  }
  return codes;
}

export function calculusArticleFileName(format: CalculusExportFormat, now = new Date()) {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade" }).format(now);
  return `mobitok-calculus-artikli-${day}.${format}`;
}

function rowLimitMessage(format: CalculusExportFormat, articles: number) {
  return format === "xls"
    ? `Excel 97-2003 (.xls) prima najviše ${countFormat.format(XLS_MAX_ROWS)} redova, a ovaj izvoz ima ` +
      `${countFormat.format(articles + 1)} sa zaglavljem. Izaberite format .xlsx.`
    : `Excel (.xlsx) prima najviše ${countFormat.format(XLSX_MAX_ROWS)} redova, a ovaj izvoz ima ` +
      `${countFormat.format(articles + 1)} sa zaglavljem.`;
}

function conflictMessage(conflicts: readonly CodeConflict[]) {
  const [example] = conflicts;
  const ids = example.productIds.slice(0, 3).join(", ") + (example.productIds.length > 3 ? ", …" : "");
  return `Izvoz je zaustavljen: ista šifra je upisana za više artikala (broj takvih šifara: ${countFormat.format(conflicts.length)}). ` +
    `Ispravite šifre u odeljku „Šifre artikala“ pa ponovo preuzmite fajl. Primer: šifra ${example.code}, ID artikala ${ids}.`;
}

// ---------------------------------------------------------------------------
// Čitanje i upis preko PostgREST-a

type AdminClient = ReturnType<typeof getAdminClient>;
type DbError = { code?: string; message?: string };
type DbPage<T> = PromiseLike<{ data: T[] | null; error: DbError | null }>;

const PAGE_SIZE = 1000; // PostgREST vraća najviše 1000 redova po upitu
const MAX_PAGES = 1000;
const ARTICLE_BATCH = 250;
const ARTICLE_BATCH_URL_BUDGET = 5000;
const ARTICLE_PARALLEL = 4;
const INSERT_BATCH = 500;
const REQUEST_TIMEOUT_MS = 20_000;
const EXPORT_BUDGET_MS = 270_000;
const unavailable = "Šifarnik artikala za Calculus trenutno nije dostupan. Pokušajte ponovo.";

function failure(step: string, error: DbError | null, message = unavailable): never {
  console.error("calculus-articles", step, error?.code ?? "", error?.message ?? "");
  throw new HttpError(503, message);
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

function readStoredMappings(db: AdminClient, deadline: AbortSignal) {
  return readPages<StoredArticleMapping>("mappings", deadline, (after, signal) => {
    let query = db.from("calculus_article_mappings").select("product_id,article_code,tax_code").order("product_id").limit(PAGE_SIZE);
    if (after !== null) query = query.gt("product_id", after);
    return query.abortSignal(signal);
  }, (row) => row.product_id);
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
        .select("id,name,barkod:specs->>Barkod,ean:specs->>EAN")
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

async function insertMappings(db: AdminClient, rows: readonly StoredArticleMapping[], actorId: string, deadline: AbortSignal) {
  // Redom po ID-u, bez pregaženja: postojeća šifra (i ručni unos u međuvremenu) uvek ostaje.
  for (let start = 0; start < rows.length; start += INSERT_BATCH) {
    const batch = rows.slice(start, start + INSERT_BATCH).map((row) => ({ ...row, updated_by: actorId }));
    const { error } = await db.from("calculus_article_mappings")
      .upsert(batch, { onConflict: "product_id", ignoreDuplicates: true })
      .abortSignal(requestSignal(deadline));
    if (error) failure("insert", error, "Nove šifre artikala nisu sačuvane. Pokušajte ponovo.");
  }
}

export type CalculusArticleExport = {
  file: Uint8Array<ArrayBuffer> | null;
  rows: number;
  newCodes: number;
  fileName: string;
  contentType: string;
};

/**
 * Dodeljuje šifre artiklima bez šifre, čuva ih i pravi fajl iz sačuvanog stanja.
 * Bez artikala za izvoz vraća `file: null`.
 */
export async function exportCalculusArticles({ mode, format, actorId, signal, env = process.env, now = new Date() }: {
  mode: CalculusExportMode;
  format: CalculusExportFormat;
  actorId: string;
  signal?: AbortSignal;
  env?: Readonly<Record<string, string | undefined>>;
  now?: Date;
}): Promise<CalculusArticleExport> {
  const budget = AbortSignal.timeout(EXPORT_BUDGET_MS);
  const deadline = signal ? AbortSignal.any([signal, budget]) : budget;
  const db = getAdminClient();
  const [ids, stored] = await Promise.all([readVisibleIds(db, deadline), readStoredMappings(db, deadline)]);
  const articles = await readArticles(db, ids, deadline);
  const legacy = legacyArticleCodes(env);
  const assigned = assignArticleCodes(articles.map((article) => article.id), stored, legacy);
  const fileName = calculusArticleFileName(format, now);
  const contentType = CALCULUS_EXPORT_CONTENT_TYPES[format];
  const count = mode === "all" ? articles.length : assigned.length;
  if (!count) return { file: null, rows: 0, newCodes: 0, fileName, contentType };
  if (count + 1 > (format === "xls" ? XLS_MAX_ROWS : XLSX_MAX_ROWS)) throw new HttpError(422, rowLimitMessage(format, count));
  const newIds = new Set(assigned.map((row) => row.product_id));
  // Sukob koji već postoji zaustavlja izvoz pre upisa, da nove šifre ne ostanu dodeljene bez fajla.
  const planned = articleConflicts(articles, articleCodes([...stored, ...assigned], legacy),
    mode === "all" ? new Set(articles.map((article) => article.id)) : newIds);
  if (planned.length) throw new HttpError(409, conflictMessage(planned));

  if (assigned.length) await insertMappings(db, assigned, actorId, deadline);
  // Fajl uvek prikazuje ono što je stvarno sačuvano.
  const current = assigned.length ? await readStoredMappings(db, deadline) : stored;
  const plan = planCalculusExport({ mode, articles, stored: current, legacy, newIds });
  if (plan.missing.length) {
    failure("verify", { message: `${plan.missing.length} without mapping` },
      `Šifra nije sačuvana za sve artikle (bez šifre: ${countFormat.format(plan.missing.length)}). Pokušajte ponovo.`);
  }
  if (plan.conflicts.length) throw new HttpError(409, conflictMessage(plan.conflicts));
  const table: SheetTable = { sheetName: CALCULUS_SHEET_NAME, columns: CALCULUS_ARTICLE_COLUMNS, rows: plan.rows };
  const file = format === "xls" ? buildXls(table) : buildXlsx(table, { modified: now });
  return { file, rows: plan.rows.length, newCodes: plan.newCodes, fileName, contentType };
}
