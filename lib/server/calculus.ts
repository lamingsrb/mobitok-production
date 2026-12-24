import { z } from "zod";
import { HttpError } from "./supabase";

const namespace = "http://tempuri.org/";
const soapNamespace = "http://schemas.xmlsoap.org/soap/envelope/";
const exportState = z.enum(["sending", "review_required", "exported"]);
export const calculusExportRow = z.object({
  state: exportState,
  buyer_status: z.enum(["matched", "created", "check", "unconfirmed"]).nullish(),
  document_id: z.string().nullable(),
  document_number: z.string().nullable().optional(),
  updated_at: z.string(),
});

export function visibleCalculusExport(row: z.infer<typeof calculusExportRow>, now = Date.now()) {
  return {
    state: row.state === "sending" && now - Date.parse(row.updated_at) >= 120_000
      ? "review_required" as const
      : row.state,
    document_id: row.document_id,
    ...(row.buyer_status ? { buyer_status: row.buyer_status } : {}),
    document_number: row.document_number ?? null,
    updated_at: row.updated_at,
  };
}

// The Calculus ASMX service returns an empty result unless every declared parameter
// is sent, by its exact WSDL name and in WSDL order (KB CALCULUS_WS_EMPTY_INCOMPLETE_SOAP_PARAMS).
// Only these methods are callable from the shop.
export const CALCULUS_METHOD_PARAMS = {
  UbaciZagDokID: [
    "vrstadokumenta", "datum", "komitentID", "magacinID", "kreatorID", "agentID", "datumprometa", "valuta",
    "valutaplacanja", "ekstdok1", "ekstdok2", "ekstdok3", "status", "prokmag", "prokknj", "zavrsen", "statusdok",
    "napomena", "nacinisporuke", "poslat", "delbroj", "magacioner", "poslao", "porn", "poug", "nacpl",
    "idloyaltykartice", "sadrzaj", "tarifa", "statusumag",
  ],
  UbaciStavDok: [
    "kljucdok", "magacin", "artusl", "sifartusl", "nazartusl", "tarifa", "kolicina", "poruceno", "nabcena", "vpcena",
    "mpcena", "popust", "poulazu", "kb", "napomena", "rabatk", "popustk", "lomk", "rabatd", "popustd", "lomd",
    "cenovniksk", "zaproizvod",
  ],
  IzbaciDok: ["kljuc"],
  PodaciArtikla: ["grupa", "sifra", "naziv", "barkod", "serbr", "nazivsvojstva", "vredsvoj", "sort", "uslov", "jezik"],
  UbaciArtUsl: ["tip", "sifra", "naziv", "jdm", "nazivukasi", "IDgrupe", "mptarifa", "vptarifa", "opis", "proizvodjac", "uvoznik"],
  UbaciKomitenta: ["sifra", "naziv", "pib", "adresa", "postbr", "mesto", "tel", "fax", "mail", "tekuci",
    "rabatk", "rabatd", "rokplacanjakupcu", "pravnofizicko", "mb"],
  PodaciKomitenta: ["sifra", "naziv", "pib", "ID", "email", "tel", "pf", "uslov"],
  PodaciOrgJed: ["sifra", "naziv", "tip", "ID"],
  SviVezaniDokumentiOperDok: ["iddok"],
  PodaciStavkiDokumenta: ["iddok"],
  FormMagDokPoProdDok: ["iddok", "prof"],
  KnjizenjeOperDok: ["kljuc", "proknjizen", "magknj"],
  PodaciDokumenata: [
    "id", "siftipdok", "prefvrstadok", "broj", "oddatuma", "dodatuma", "komitent", "magacin", "kreator", "valuta", "uslov",
  ],
} as const;
type CalculusMethod = keyof typeof CALCULUS_METHOD_PARAMS;
type MethodValues<M extends CalculusMethod> = Partial<Record<(typeof CALCULUS_METHOD_PARAMS)[M][number], string>>;

const xmlField = z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f￾￿]+$/u);
const calculusId = z.string().regex(/^[1-9][0-9]{0,9}$/);
// A mode is required even when the historical confirmation flags are present.
// Strict branches prevent misspelled or contradictory approvals from enabling writes.
const taxRates = z.record(xmlField, z.number().min(0).max(100));
const purchaseFields = {
  documentType: z.literal("UKM"),
  dateSource: z.enum(["receipt", "invoice"]),
  draftCalculationConfirmed: z.literal(true),
  suppliers: z.record(xmlField, z.strictObject({ customerId: calculusId })),
  taxRates,
};
export const calculusPurchaseSettings = z.discriminatedUnion("mode", [
  z.strictObject({ ...purchaseFields, mode: z.literal("draft") }),
  z.strictObject({ ...purchaseFields, mode: z.literal("post"), formReceiptConfirmed: z.literal(true),
    linkedFieldsConfirmed: z.literal(true), warehousePostingConfirmed: z.literal(true) }),
]);
const packingFields = {
  // The vendor must confirm which date FormMagDokPoProdDok uses, without altering the FA.
  formDateSource: z.enum(["fa", "packing"]),
  datesConfirmed: z.literal(true),
  linkedFieldsConfirmed: z.literal(true),
  stockProcedureConfirmed: z.literal(true),
  taxRates,
};
export const calculusPackingSettings = z.discriminatedUnion("mode", [
  // Form has no parameter to force a draft. This requires a verified nonposting service configuration.
  z.strictObject({ ...packingFields, mode: z.literal("draft"), draftFormConfirmed: z.literal(true) }),
  z.strictObject({ ...packingFields, mode: z.literal("post"), warehousePostingConfirmed: z.literal(true) }),
]);
const draftSettings = z.object({
  // Calculus IDs (not codes): the shared retail customer has no code in Calculus.
  customerId: calculusId,
  warehouseId: calculusId,
  creatorId: calculusId,
  // Line items reference the warehouse by its code.
  warehouseCode: xmlField.optional(),
  currencyCode: xmlField,
  documentTypes: z.object({ cod: xmlField, card: xmlField, ips_qr: xmlField }),
  delivery: z.object({ code: xmlField, name: xmlField, tax: xmlField }),
  // A missing or invalid approval disables only that worker, preserving the existing FA workflow.
  purchase: calculusPurchaseSettings.optional().catch(undefined),
  packing: calculusPackingSettings.optional().catch(undefined),
});
export type CalculusDraftSettings = z.infer<typeof draftSettings>;

export function loadCalculusDraftConfig(env: Readonly<Record<string, string | undefined>> = process.env) {
  const unavailable = "Podešavanja za slanje u Calculus nisu završena.";
  try {
    const url = new URL(env.CALCULUS_SOAP_URL ?? "");
    const authorization = env.CALCULUS_SOAP_AUTHORIZATION?.trim() || null;
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.search ||
      url.hash || !url.pathname.toLowerCase().endsWith(".asmx") ||
      (authorization !== null && !/^(?:Basic|Bearer) [\x21-\x7e]+$/.test(authorization))
    ) throw new Error(unavailable);
    const settings = draftSettings.parse(JSON.parse(env.CALCULUS_DRAFT_SETTINGS ?? ""));
    return { url, authorization, settings };
  } catch {
    throw new HttpError(503, unavailable);
  }
}
export type CalculusConfig = ReturnType<typeof loadCalculusDraftConfig>;

type Money = number | string | null;
export type CalculusOrderSnapshot = {
  reference: string;
  payment_method: string;
  payment_status?: string | null;
  customer?: unknown;
  total: Money;
  discount_percent: Money;
  delivery_fee_snapshot: Money;
  payable_total: Money;
  order_items: {
    product_id: string;
    name?: string;
    quantity: number;
    unit_price: Money;
    line_total: Money;
    supplier_sku?: string | null;
  }[];
};

function minorUnits(value: Money) {
  if (value === null || !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(value))) return null;
  return Math.round(Number(value) * 100);
}

const customerSchema = z.object({
  fullName: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  postalCode: z.string().optional(),
  note: z.string().optional(),
  billingCompany: z.object({ name: z.string(), pib: z.string() }).nullish(),
});

const paymentLabels: Record<string, string> = {
  cod: "plaćanje pouzećem",
  card: "plaćanje karticom",
  ips_qr: "plaćeno IPS QR uplatom",
};

function clean(value: unknown, max: number) {
  return typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
}

// Same layout as the manual template in Calculus (FA POS-2-5/26 from 10.12.2026):
// name, address, phone, e-mail, then company, customer note and the shop reference.
export function calculusCustomerNote(order: Pick<CalculusOrderSnapshot, "reference" | "payment_method" | "payment_status" | "customer">) {
  const parsed = customerSchema.safeParse(order.customer ?? {});
  const customer = parsed.success ? parsed.data : {};
  const place = [clean(customer.postalCode, 12), clean(customer.city, 80)].filter(Boolean).join(" ");
  const lines = [
    clean(customer.fullName, 120),
    [clean(customer.address, 160), place].filter(Boolean).join(", "),
    clean(customer.phone, 40),
    clean(customer.email, 254),
  ];
  const company = customer.billingCompany;
  if (company && clean(company.name, 160))
    lines.push(`Firma: ${clean(company.name, 160)}${clean(company.pib, 20) ? `, PIB ${clean(company.pib, 20)}` : ""}`);
  const note = clean(customer.note, 300);
  if (note) lines.push(`Napomena kupca: ${note}`);
  const payment = order.payment_method === "card" && order.payment_status === "authorized"
    ? "kartica, sredstva rezervisana pri izradi nacrta, bez otkupnine"
    : order.payment_method === "card" && order.payment_status === "paid"
      ? "plaćeno karticom" : paymentLabels[order.payment_method] ?? order.payment_method;
  lines.push(`Porudžbina ${order.reference} (${payment})`);
  return lines.filter(Boolean).join("\n");
}

export function calculusCompanyPib(customer: unknown) {
  const parsed = customerSchema.safeParse(customer ?? {});
  const pib = parsed.success ? clean(parsed.data.billingCompany?.pib, 20) : "";
  return /^\d{9}$/.test(pib) ? pib : null;
}

// Rows in calculus_article_mappings saved before this moment came from the retired automatic
// numbering of 02.12.2026 (100001+). That catalog was never imported: Calculus holds the
// supplier codes (PodaciArtikla, 11.12.2026), so only codes confirmed later in the admin count.
export const CALCULUS_MANUAL_MAPPINGS_SINCE = "2026-12-07T00:00:00Z";

// Codes are only sent to Calculus as exact values; quotes and wildcards are not accepted.
export function calculusCodeUsable(code: string | null | undefined): code is string {
  return typeof code === "string" && xmlField.safeParse(code).success && code === code.trim() && !/['%*?\\]/.test(code);
}

const taxRate = (tax: string) => {
  const match = /^PDV(\d{1,2})$/i.exec(tax);
  return match ? Number(match[1]) / 100 : null;
};

export type CalculusDraftLine = {
  artusl: "A" | "U";
  sifartusl: string;
  nazartusl: string;
  tarifa: string;
  kolicina: string;
  mpcena: string;
  vpcena: string;
};

export function prepareCalculusDraft(
  order: CalculusOrderSnapshot,
  settings: CalculusDraftSettings,
  codes: Readonly<Record<string, { code: string; tax?: string | null }>>,
  today = new Date(),
) {
  if (minorUnits(order.discount_percent) !== 0)
    throw new HttpError(409, "Prenos porudžbina sa popustom zahteva ručnu obradu u Calculusu.");
  const delivery = minorUnits(order.delivery_fee_snapshot);
  const total = minorUnits(order.total);
  const payable = minorUnits(order.payable_total);
  if (delivery === null || total === null || payable === null || payable !== total + delivery || payable <= 0)
    throw new HttpError(409, "Proverite sačuvane iznose porudžbine i dostave pre prenosa u Calculus.");
  if (!/^MT-[A-F\d]{10}$/.test(order.reference) || !order.order_items.length)
    throw new HttpError(409, "Porudžbina nema važeću referencu ili stavke za prenos.");
  const method = order.payment_method;
  if (method !== "cod" && method !== "card" && method !== "ips_qr")
    throw new HttpError(409, "Način plaćanja porudžbine nema vrstu dokumenta u Calculusu.");

  let itemTotal = 0;
  const lines: (Omit<CalculusDraftLine, "tarifa" | "nazartusl" | "vpcena"> & { tarifa: string | null; name: string })[] =
    order.order_items.map((item) => {
      const mapped = Object.hasOwn(codes, item.product_id) ? codes[item.product_id] : undefined;
      const itemName = item.name?.trim().slice(0, 110) ?? "";
      if (!mapped || !calculusCodeUsable(mapped.code)) {
        throw new HttpError(409, itemName
          ? `Nedostaje šifra u Calculusu za „${itemName}“.`
          : "Za najmanje jedan artikal nedostaje šifra u Calculusu.");
      }
      const unitPrice = minorUnits(item.unit_price);
      const lineTotal = minorUnits(item.line_total);
      if (unitPrice === null || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 20 ||
        lineTotal !== unitPrice * item.quantity)
        throw new HttpError(409, "Iznos ili količina stavke zahtevaju proveru pre prenosa u Calculus.");
      itemTotal += lineTotal;
      return {
        artusl: "A" as const,
        sifartusl: mapped.code,
        tarifa: mapped.tax?.trim() || null,
        name: itemName,
        kolicina: String(item.quantity),
        mpcena: (unitPrice / 100).toFixed(2),
      };
    });
  if (itemTotal !== total)
    throw new HttpError(409, "Zbir stavki ne odgovara sačuvanom iznosu porudžbine.");
  if (delivery > 0) {
    lines.push({
      artusl: "U",
      sifartusl: settings.delivery.code,
      tarifa: settings.delivery.tax,
      name: settings.delivery.name,
      kolicina: "1",
      mpcena: (delivery / 100).toFixed(2),
    });
  }

  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade" }).format(today);
  return {
    header: {
      vrstadokumenta: settings.documentTypes[method],
      datum: date,
      komitentID: settings.customerId,
      magacinID: settings.warehouseId,
      kreatorID: settings.creatorId,
      datumprometa: date,
      valuta: settings.currencyCode,
      valutaplacanja: date,
      ekstdok1: order.reference,
      status: "B",
      prokmag: "N",
      prokknj: "N",
      zavrsen: "N",
      napomena: calculusCustomerNote(order),
      tarifa: "M",
    },
    companyPib: calculusCompanyPib(order.customer),
    warehouseCode: settings.warehouseCode,
    lines,
  };
}
export type CalculusDraft = ReturnType<typeof prepareCalculusDraft>;

const xmlEntities: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
};
const escapeXml = (value: string) => value.replace(/[&<>"']/g, (character) => xmlEntities[character]);
function decodeXml(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "amp") return "&";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number(lower.slice(1));
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

async function readLimited(response: Response, maxBytes: number) {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new Error("Calculus response too large");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("Calculus response too large");
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

// A complete answer without a Result: the service processed the call and refused it.
// Unlike a timeout, this cannot hide a finished write.
export class CalculusRefusal extends Error {}

export async function callCalculus<M extends CalculusMethod>(
  config: Pick<CalculusConfig, "url" | "authorization">,
  method: M,
  values: MethodValues<M>,
  { deadline, timeout = 15_000, maxBytes = 1_000_000 }: { deadline: number; timeout?: number; maxBytes?: number },
) {
  const params: readonly string[] = CALCULUS_METHOD_PARAMS[method];
  for (const key of Object.keys(values)) if (!params.includes(key)) throw new Error(`Unknown Calculus parameter ${key}`);
  const fields = params.map((name) =>
    `<${name}>${escapeXml((values as Record<string, string | undefined>)[name] ?? "")}</${name}>`).join("");
  const timeLeft = deadline - Date.now();
  if (timeLeft <= 0) throw new Error("Calculus deadline exceeded");
  const response = await fetch(config.url, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(Math.min(timeout, timeLeft)),
    headers: {
      ...(config.authorization ? { Authorization: config.authorization } : {}),
      "Content-Type": "text/xml; charset=utf-8",
      SOAPAction: `"${namespace}${method}"`,
    },
    body: `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="${soapNamespace}"><soap:Body><${method} xmlns="${namespace}">${fields}</${method}></soap:Body></soap:Envelope>`,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("Calculus SOAP request rejected");
  }
  const xml = (await readLimited(response, maxBytes)).trim();
  const envelope = xml.match(
    /^(?:<\?xml[^<>]*\?>\s*)?<([\w-]+):Envelope\b([^<>]*)>\s*<\1:Body>\s*([\s\S]*?)\s*<\/\1:Body>\s*<\/\1:Envelope>$/,
  );
  if (!envelope || !envelope[2].includes(`xmlns:${envelope[1]}="${soapNamespace}"`))
    throw new Error("Unexpected Calculus SOAP envelope");
  const body = envelope[3];
  const result = body.match(new RegExp(
    `^<${method}Response xmlns="${namespace}">\\s*(?:<${method}Result\\s*/>|<${method}Result>([\\s\\S]*)</${method}Result>)\\s*</${method}Response>$`,
  ));
  if (!result) {
    if (new RegExp(`^<${method}Response xmlns="${namespace}"\\s*(?:/>|>\\s*</${method}Response>)$`).test(body))
      throw new CalculusRefusal("Calculus refused the request without a message");
    throw new Error("Calculus returned an unexpected response");
  }
  return result[1] ?? "";
}

// Only accept the single positive ID in the ASMX response for an insert.
// Faults, business messages, and unexpected XML all require manual reconciliation.
async function insert<M extends "UbaciZagDokID" | "UbaciStavDok">(
  config: CalculusConfig, method: M, values: MethodValues<M>, deadline: number,
) {
  const result = (await callCalculus(config, method, values, { deadline, timeout: 15_000, maxBytes: 16_384 })).trim();
  if (!/^[1-9][0-9]{0,9}$/.test(result)) throw new Error("Calculus did not return a document or line ID");
  return result;
}

// ADO.NET DataSet rows inside <NewDataSet>; an empty diffgram means no rows.
export function calculusRows(result: string) {
  const dataSet = result.match(/<NewDataSet\b[^>]*>([\s\S]*?)<\/NewDataSet>/);
  if (!dataSet) return [];
  const rows: Record<string, string>[] = [];
  for (const row of dataSet[1].matchAll(/<(Table\d*)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    const fields: Record<string, string> = {};
    for (const field of row[2].matchAll(/<([A-Za-z_][\w.-]*)(?:\s*\/>|>([^<]*)<\/\1>)/g))
      fields[field[1]] = decodeXml(field[2] ?? "").trim();
    rows.push(fields);
  }
  return rows;
}

// A scalar, missing Result or malformed dataset must never be interpreted as
// confirmation that a document has disappeared or has no linked documents.
export function confirmedCalculusRows(result: string) {
  const unavailable = () => new HttpError(503, "Calculus nije potvrdio podatke dokumenta.");
  if (!/<(?:[\w-]+:)?schema\b[^>]*>/i.test(result)) throw unavailable();
  const diffgram = result.match(/<([\w-]+):diffgram\b([^<>]*?)(?:\s*\/>|>([\s\S]*?)<\/\1:diffgram>)\s*$/);
  if (!diffgram || !diffgram[2].includes("urn:schemas-microsoft-com:xml-diffgram-v1"))
    throw unavailable();
  const body = (diffgram[3] ?? "").trim();
  if (!body || /^<NewDataSet\b[^>]*\/>$/.test(body)) return [];
  const data = body.match(/^<NewDataSet\b[^>]*>([\s\S]*?)<\/NewDataSet>$/);
  if (!data) throw unavailable();
  const rows: Record<string, string>[] = [];
  let rowEnd = 0;
  for (const row of data[1].matchAll(/<(Table\d*)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    if (data[1].slice(rowEnd, row.index).trim()) throw unavailable();
    const fields: Record<string, string> = Object.create(null);
    let fieldEnd = 0;
    for (const field of row[2].matchAll(/<([A-Za-z_][\w.-]*)(?:\s*\/>|>([^<]*)<\/\1>)/g)) {
      if (row[2].slice(fieldEnd, field.index).trim() || Object.hasOwn(fields, field[1])) throw unavailable();
      fields[field[1]] = decodeXml(field[2] ?? "").trim();
      fieldEnd = field.index + field[0].length;
    }
    if (row[2].slice(fieldEnd).trim() || !Object.keys(fields).length) throw unavailable();
    rows.push(fields);
    rowEnd = row.index + row[0].length;
  }
  if (data[1].slice(rowEnd).trim()) throw unavailable();
  return rows;
}

export type CalculusWarehouse = { id: string; code: string; name: string };
const warehouseCache = new WeakMap<CalculusConfig, { warehouse: CalculusWarehouse; expires: number }>();

export async function resolveCalculusWarehouse(config: CalculusConfig, deadline: number): Promise<CalculusWarehouse> {
  const cached = warehouseCache.get(config);
  if (cached && cached.expires > Date.now()) return cached.warehouse;
  const rows = confirmedCalculusRows(await callCalculus(config, "PodaciOrgJed", { ID: config.settings.warehouseId }, { deadline }));
  const row = rows[0];
  if (rows.length !== 1 || row.ID !== config.settings.warehouseId || !xmlField.safeParse(row.sifra).success)
    throw new HttpError(409, "Calculus nije potvrdio tačnu šifru podešenog magacina. Proverite organizacionu jedinicu pre slanja.");
  const warehouse = { id: row.ID, code: row.sifra, name: clean(row.interninaziv ?? row.naziv, 120) || row.sifra };
  if (config.settings.warehouseCode && config.settings.warehouseCode !== warehouse.code)
    console.warn("Calculus: podešena šifra magacina se razlikuje od aktuelne šifre organizacione jedinice.");
  warehouseCache.set(config, { warehouse, expires: Date.now() + 60_000 });
  return warehouse;
}

export type CalculusArticle = { code: string; name: string; tax: string };

export async function findCalculusArticle(config: CalculusConfig, code: string, deadline: number) {
  if (!calculusCodeUsable(code)) return null;
  const rows = calculusRows(await callCalculus(config, "PodaciArtikla", { sifra: code }, { deadline, timeout: 20_000 }));
  const row = rows.find((candidate) => candidate.sifra === code && candidate.nekoristise !== "D");
  if (!row || !row.pdvstopa || !xmlField.safeParse(row.pdvstopa).success) return null;
  return { code, name: clean(row.naziv, 200) || code, tax: row.pdvstopa } satisfies CalculusArticle;
}

export async function findCalculusCompany(config: CalculusConfig, pib: string, deadline: number) {
  const rows = calculusRows(await callCalculus(config, "PodaciKomitenta", { pib }, { deadline, timeout: 20_000 }));
  const matches = rows.filter((row) => row.pib === pib && /^[1-9][0-9]{0,9}$/.test(row.ID ?? ""));
  return matches.length === 1 ? matches[0].ID : null;
}

export type CalculusDocument = {
  id: string; number: string; prefix: string; status: string; finished: string; warehousePosted: string; booked: string;
  reference: string; fiscalNumber: string | null; fiscalKnown: boolean; stornoCode: string;
  warehouseStatus: string | null; paymentName: string | null; sent: string | null;
};

export async function readCalculusDocument(config: CalculusConfig, id: string, deadline: number) {
  const raw = await callCalculus(config, "PodaciDokumenata", { id }, { deadline, timeout: 20_000 });
  const rows = confirmedCalculusRows(raw);
  if (!rows.length) return null;
  const row = rows[0];
  if (rows.length !== 1 || row.ID !== id)
    throw new HttpError(409, "Calculus nije potvrdio identitet dokumenta. Proverite ga po referenci porudžbine.");
  // The deployed service uses stornodok, while the WS manual names it StornoDok.
  // Only an unambiguous R is positive evidence of a regular, non-reversal document.
  const flags = Object.entries(row).filter(([name]) => name.toLowerCase() === "stornodok");
  const flag = row.stornodok ?? row.StornoDok;
  const stornoCode = (flag === "R" || flag === "S") && flags.every(([, value]) => value === flag) ? flag : "";
  return {
    id,
    number: clean(row.BrojDOk ?? row.BrojDok, 60),
    prefix: row.Prefiks ?? "",
    status: row.Status ?? "",
    stornoCode,
    finished: row.zavrsen ?? "",
    warehousePosted: row.ProkMag ?? "",
    booked: row.ProkKnj ?? "",
    reference: row.EkstDok1 ?? "",
    fiscalNumber: row.BrojFiskala || null,
    fiscalKnown: Object.hasOwn(row, "BrojFiskala") || /<(?:[\w-]+:)?element\b[^>]*\bname="BrojFiskala"/.test(raw),
    warehouseStatus: row.StatusUMag || null,
    paymentName: row.NacPl || null,
    sent: row.Poslat || null,
  } satisfies CalculusDocument;
}

export async function readCalculusLinkedDocuments(config: CalculusConfig, id: string, deadline: number) {
  const rows = confirmedCalculusRows(await callCalculus(config, "SviVezaniDokumentiOperDok", { iddok: id }, { deadline }));
  return rows.map((row) => {
    if (!calculusId.safeParse(row.Kljuc).success)
      throw new HttpError(503, "Calculus nije potvrdio identitet vezanog dokumenta.");
    return { id: row.Kljuc, number: clean(row.Broj, 60), type: row.SifraTipa ?? "" };
  });
}

// A draft the shop created and nobody fiscalized, completed, posted or booked.
// Linked documents and the order reference are checked separately before removal.
export function calculusDraftRemovable(document: Omit<CalculusDocument, "stornoCode">, settings: CalculusDraftSettings) {
  return Object.values(settings.documentTypes).includes(document.prefix) && document.status === "B" &&
    document.finished === "N" && document.warehousePosted === "N" && document.booked === "N" &&
    document.fiscalKnown && !document.fiscalNumber;
}

export async function deleteCalculusDocument(config: CalculusConfig, id: string, deadline: number) {
  await callCalculus(config, "IzbaciDok", { kljuc: id }, { deadline, timeout: 20_000, maxBytes: 16_384 });
}

// Fills in the Calculus article name and tax rate. A missing article is first offered to
// addMissing; without it the transfer is blocked with a message for staff instead of
// creating a half-filled document.
export async function resolveCalculusDraft(
  config: CalculusConfig, draft: CalculusDraft, deadline: number,
  addMissing?: (code: string) => Promise<CalculusArticle | null>,
) {
  const articles = new Map<string, CalculusArticle>();
  for (const line of draft.lines) {
    if (line.artusl !== "A" || articles.has(line.sifartusl)) continue;
    const article = await findCalculusArticle(config, line.sifartusl, deadline) ?? await addMissing?.(line.sifartusl);
    if (!article) {
      throw new HttpError(409, `Artikal ${line.sifartusl}${line.name ? ` („${line.name}“)` : ""} nije u šifarniku Calculusa. ` +
        "Preuzmite nove artikle u odeljku Calculus, uvezite ih i pošaljite porudžbinu ponovo.");
    }
    articles.set(line.sifartusl, article);
  }
  const customerId = draft.companyPib
    ? await findCalculusCompany(config, draft.companyPib, deadline) ?? draft.header.komitentID
    : draft.header.komitentID;
  const lines: CalculusDraftLine[] = draft.lines.map((line) => {
    const article = line.artusl === "A" ? articles.get(line.sifartusl) : undefined;
    const tarifa = line.tarifa ?? article?.tax ?? "";
    const rate = taxRate(tarifa);
    return {
      artusl: line.artusl,
      sifartusl: line.sifartusl,
      nazartusl: article?.name ?? line.name,
      tarifa,
      kolicina: line.kolicina,
      mpcena: line.mpcena,
      vpcena: rate === null ? "" : (Math.round((Number(line.mpcena) / (1 + rate)) * 100) / 100).toFixed(2),
    };
  });
  const warehouse = await resolveCalculusWarehouse(config, deadline);
  return { header: { ...draft.header, komitentID: customerId }, warehouseCode: warehouse.code, lines };
}
export type ResolvedCalculusDraft = Awaited<ReturnType<typeof resolveCalculusDraft>>;

export async function writeCalculusDraft(
  config: CalculusConfig,
  draft: ResolvedCalculusDraft,
  saveDocumentId: (id: string) => Promise<void>,
) {
  const deadline = Date.now() + 60_000;
  const documentId = await insert(config, "UbaciZagDokID", draft.header, deadline);
  await saveDocumentId(documentId);
  for (const line of draft.lines) {
    await insert(config, "UbaciStavDok", {
      kljucdok: documentId,
      magacin: draft.warehouseCode,
      ...line,
    }, deadline);
  }
  // The number is for staff only; a failed read does not undo a saved draft.
  const document = await readCalculusDocument(config, documentId, Math.max(deadline, Date.now() + 10_000)).catch(() => null);
  return { documentId, documentNumber: document?.number || null };
}
