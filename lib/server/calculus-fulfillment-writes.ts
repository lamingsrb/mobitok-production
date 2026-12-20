import { z } from "zod";
import {
  CALCULUS_MANUAL_MAPPINGS_SINCE, callCalculus, calculusCodeUsable, calculusPackingSettings, calculusPurchaseSettings, confirmedCalculusRows,
  loadCalculusDraftConfig, prepareCalculusDraft, readCalculusLinkedDocuments, resolveCalculusWarehouse,
  type CalculusConfig, type CalculusOrderSnapshot,
} from "./calculus";
import { getAdminClient, HttpError } from "./supabase";

type Kind = "ukm" | "otp";
type Mode = "draft" | "post";
const jobSchema = z.object({
  id: z.string().uuid(), kind: z.enum(["ukm", "otp"]), target_id: z.string().uuid(),
  lease_token: z.string().uuid(), attempt_count: z.number().int().positive(),
  write_started: z.boolean(), write_step: z.string().nullable(), write_pending: z.boolean(),
  document_id: z.string().nullable(), document_number: z.string().nullable(),
  related_document_id: z.string().nullable(), related_document_number: z.string().nullable(),
});
export type FulfillmentJob = z.infer<typeof jobSchema>;
type Checkpoint = {
  p_write_started?: boolean; p_write_step?: string; p_write_confirmed?: boolean;
  p_document_id?: string; p_document_number?: string;
  p_related_document_id?: string; p_related_document_number?: string;
};
type Persist = (patch: Checkpoint) => Promise<void>;
type RecordFiscal = (evidence: { documentId: string; documentNumber: string; fiscalNumber: string }) => Promise<void>;
export type FulfillmentArticleSnapshot = {
  productId: string; supplierSku: string | null; mappedCode?: string; mappedTax?: string | null;
};
export type ReceiptSnapshot = {
  kind: "ukm"; id: string; supplier: string; invoiceNumber: string; invoiceDate: string | null;
  orderReference: string; receivedOn: string;
  lines: (FulfillmentArticleSnapshot & { quantity: number; unitCostNet: number | string | null; salePriceGross: number | string })[];
};
export type PackingSnapshot = {
  kind: "otp"; sourceDocumentId: string; packedOn: string; latestReceiptDate: string;
  locallyFiscalized: boolean; order: CalculusOrderSnapshot;
  articles: FulfillmentArticleSnapshot[];
};
export type FulfillmentSnapshot = ReceiptSnapshot | PackingSnapshot;
type ExpectedLine = { code: string; name: string; tax: string; quantity: number; net: number; gross: number; cost: number | null };
type Row = Record<string, string>;
type Document = { id: string; number: string; prefix: string; date: string; row: Row; fiscalKnown: boolean };
class ReviewRequired extends Error {}
const requireReview = (message: string): never => { throw new ReviewRequired(message); };
function confirmConnection(config: CalculusConfig) {
  if (config.url.protocol !== "https:" || !config.authorization)
    requireReview("Za prenos UKM i OTP potrebna je potvrđena zaštićena veza sa Calculusom.");
}
// Keep the mode in every durable step, so a settings change cannot escalate an interrupted draft.
function confirmMode(job: FulfillmentJob, mode: Mode) {
  const step = job.write_step;
  const allowed = mode === "draft"
    ? (job.kind === "otp" ? /^draft:form$/ : /^draft:(?:header|line:(?:0|[1-9]\d*))$/)
    : (job.kind === "otp" ? /^(?:form|post)$/ : /^(?:header|line:(?:0|[1-9]\d*)|form|post)$/);
  if (job.write_started !== (step !== null) || (job.write_pending && !job.write_started) ||
    (step !== null && !allowed.test(step)) ||
    (mode === "draft" && (job.related_document_id || job.related_document_number)))
    requireReview("Način obrade ili prethodni korak prenosa se promenio. Proverite postojeći dokument u Calculusu.");
}
const validId = (value: string | null | undefined): value is string => !!value && /^[1-9]\d{0,9}$/.test(value);
const localDay = (date = new Date()) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Belgrade" }).format(date);
function day(value: string | undefined | null) {
  const matched = value?.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/);
  if (!matched || Number.isNaN(Date.parse(matched[1] + "T00:00:00Z")) || new Date(matched[1] + "T00:00:00Z").toISOString().slice(0, 10) !== matched[1])
    return requireReview("Calculus nije potvrdio datum dokumenta. Proverite datume prijema i otpreme.");
  return matched[1];
}
function cents(value: string | number | null | undefined): number {
  if (value == null || !/^\d{1,10}(?:\.\d+)?$/.test(String(value))) return requireReview("Proverite količine i novčane iznose pre prenosa u Calculus.");
  const [whole, fraction = ""] = String(value).split(".");
  const result = Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, "0")) + ((fraction[2] ?? "0") >= "5" ? 1 : 0);
  if (!Number.isSafeInteger(result)) return requireReview("Iznos nije potvrđen za prenos u Calculus.");
  return result;
}
function units(value: string | number) {
  if (String(value).trim() === "" || !/^\d+(?:\.0+)?$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
    return requireReview("Calculus nije potvrdio ispravne količine robe.");
  return Number(value);
}
const amount = (value: number) => (value / 100).toFixed(2);
function netPrice(gross: number, tax: string, rates: Record<string, number>) {
  if (!Object.hasOwn(rates, tax)) return requireReview("Poreska tarifa artikla nije potvrđena za automatski prenos.");
  return Math.round(gross * 100 / (100 + rates[tax]));
}
function combineLines(lines: ExpectedLine[]) {
  const byCode = new Map<string, ExpectedLine>();
  for (const line of lines) {
    const previous = byCode.get(line.code);
    if (!previous) { byCode.set(line.code, { ...line }); continue; }
    if (previous.gross !== line.gross || previous.net !== line.net || previous.tax !== line.tax || previous.cost !== line.cost)
      return requireReview("Ista šifra artikla ima različite cene ili poresku tarifu. Potrebna je ručna obrada dokumenta.");
    previous.quantity += line.quantity;
  }
  return [...byCode.values()].sort((a, b) => a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
}
async function resolveArticles(config: CalculusConfig, items: FulfillmentArticleSnapshot[], deadline: number) {
  const articles = new Map<string, { code: string; name: string; tax: string }>();
  const cache = new Map<string, { code: string; name: string; tax: string }>();
  for (const item of items) {
    const code = item.mappedCode ?? item.supplierSku;
    if (!calculusCodeUsable(code)) return requireReview("Najmanje jedan artikal nema potvrđenu šifru u Calculusu.");
    let article = cache.get(code);
    if (!article) {
      const rows = confirmedCalculusRows(await callCalculus(config, "PodaciArtikla", { sifra: code }, { deadline }));
      const row = rows[0];
      if (rows.length !== 1 || row.sifra !== code || row.nekoristise === "D" || !row.pdvstopa || !row.naziv || row.naziv.length > 200)
        return requireReview("Šifra i poreska tarifa artikla nisu jednoznačno potvrđene u Calculusu.");
      article = { code, name: row.naziv, tax: row.pdvstopa };
      cache.set(code, article);
    }
    if (item.mappedTax && item.mappedTax !== article.tax) return requireReview("Poreska tarifa ručno povezane šifre razlikuje se od Calculusa.");
    const previous = articles.get(item.productId);
    if (previous && previous.code !== article.code) return requireReview("Isti artikal ima neusklađene šifre u porudžbinama.");
    articles.set(item.productId, article);
  }
  return articles;
}
async function readDocument(config: CalculusConfig, id: string, deadline: number): Promise<Document> {
  if (!validId(id)) return requireReview("Calculus dokument nema ispravan identifikator.");
  const raw = await callCalculus(config, "PodaciDokumenata", { id }, { deadline });
  const rows = confirmedCalculusRows(raw);
  const row = rows[0];
  const number = row?.BrojDOk ?? row?.BrojDok;
  if (rows.length !== 1 || row.ID !== id || !number || number.length > 60 || !row.Prefiks)
    return requireReview("Calculus nije potvrdio identitet i broj dokumenta.");
  return { id, number, prefix: row.Prefiks, date: day(row.Datum ?? row.datum), row,
    fiscalKnown: Object.hasOwn(row, "BrojFiskala") || /<(?:[\w-]+:)?element\b[^>]*\bname="BrojFiskala"/.test(raw) };
}
function confirmWarehouse(document: Document, warehouse: string) {
  if ((document.row.MagacinSifra ?? document.row.magacinsifra) !== warehouse)
    requireReview("Calculus nije potvrdio da dokument pripada izabranom magacinu.");
}
function untouched(document: Document) {
  const row = document.row;
  return document.fiscalKnown && row.Status === "B" && row.zavrsen === "N" && row.ProkMag === "N" && row.ProkKnj === "N" && !row.BrojFiskala;
}
async function readLines(config: CalculusConfig, id: string, deadline: number) {
  return confirmedCalculusRows(await callCalculus(config, "PodaciStavkiDokumenta", { iddok: id }, { deadline }));
}
// Linked movement documents may omit tariff and warehouse in their read projection.
// This is allowed only in the separately confirmed Form/warehouse-posting configuration.
function verifyLines(rows: Row[], expected: ExpectedLine[], warehouse: string, options: { subset?: boolean; linked?: boolean; combine?: boolean } = {}) {
  const byCode = new Map(expected.map((line) => [line.code, line]));
  const observed = new Map<string, number>();
  for (const row of rows) {
    const line = byCode.get(row.sifartusl);
    if (!line || cents(row.mpcena) !== line.gross || cents(row.vpcena) !== line.net ||
      (line.cost !== null && cents(row.cenanab) !== line.cost) ||
      ((!options.linked || !!row.tarifa) && row.tarifa !== line.tax) ||
      ((!options.linked || !!row.siframagacina) && row.siframagacina !== warehouse) ||
      (!options.combine && observed.has(line.code)))
      return requireReview("Stavke Calculusa se razlikuju od potvrđene robe, količina, cena ili magacina.");
    observed.set(line.code, (observed.get(line.code) ?? 0) + units(row.kolicina));
  }
  for (const line of expected) {
    if ((observed.has(line.code) || !options.subset) && observed.get(line.code) !== line.quantity)
      return requireReview("Količine u Calculusu se ne podudaraju sa potvrđenim količinama robe.");
  }
  return observed;
}
function ledger(job: FulfillmentJob, persist: Persist, deadline: number) {
  async function save(patch: Checkpoint) {
    await persist(patch);
    if (patch.p_document_id) job.document_id = patch.p_document_id;
    if (patch.p_document_number) job.document_number = patch.p_document_number;
    if (patch.p_related_document_id) job.related_document_id = patch.p_related_document_id;
    if (patch.p_related_document_number) job.related_document_number = patch.p_related_document_number;
    if (patch.p_write_started) { job.write_started = true; job.write_pending = true; job.write_step = patch.p_write_step!; }
    if (patch.p_write_confirmed) job.write_pending = false;
  }
  return {
    save,
    start: async (step: string) => {
      if (job.write_pending) requireReview("Prethodni upis u Calculus nije potvrđen. Proverite postojeći dokument.");
      if (deadline - Date.now() < 8_000) throw new Error("Fulfillment deadline exceeded");
      // A checkpoint response can be lost after the database committed it.
      // Conservatively block rather than scheduling an uncertain write attempt.
      job.write_started = true;
      await save({ p_write_started: true, p_write_step: step });
    },
    confirm: async (step: string, patch: Checkpoint = {}) => {
      if (!job.write_pending || job.write_step !== step) requireReview("Nije moguće potvrditi nepoznat korak upisa u Calculus.");
      await save({ ...patch, p_write_confirmed: true, p_write_step: step });
    },
  };
}
type Ledger = ReturnType<typeof ledger>;

async function insertId<M extends "UbaciZagDokID" | "UbaciStavDok">(config: CalculusConfig, method: M, values: Parameters<typeof callCalculus<M>>[2], deadline: number) {
  const result = (await callCalculus(config, method, values, { deadline, maxBytes: 16_384 })).trim();
  if (!validId(result)) requireReview("Calculus nije potvrdio ID upisanog dokumenta ili stavke. Proverite postojeći upis pre ponavljanja.");
  return result;
}
async function readMovement(config: CalculusConfig, id: string, prefix: "PRE" | "OTP", date: string, warehouse: string, expected: ExpectedLine[], deadline: number) {
  const doc = await readDocument(config, id, deadline);
  if (doc.prefix !== prefix || doc.date !== date) return requireReview("Vezani dokument ima neprihvatljivu vrstu ili datum.");
  confirmWarehouse(doc, warehouse);
  verifyLines(await readLines(config, id, deadline), expected, warehouse, { linked: true, combine: true });
  return doc;
}
async function processMovement({ config, job, journal, source, prefix, mode, date, warehouse, expected, prohibitWrite, checkSource, deadline }: {
  config: CalculusConfig; job: FulfillmentJob; journal: Ledger; source: Document; prefix: "PRE" | "OTP";
  mode: Mode; date: string; warehouse: string; expected: ExpectedLine[]; prohibitWrite: boolean;
  checkSource: () => Promise<void>; deadline: number;
}) {
  const related = prefix === "PRE";
  if (related && mode !== "post") return requireReview("U režimu nacrta nije dozvoljeno formiranje prijemnice.");
  const formStep = mode === "draft" ? "draft:form" : "form";
  const savedId = related ? job.related_document_id : job.document_id;
  const linkType = related ? "MUEPRIJEM" : "MIEOTPREM";
  async function linkedId(number?: string) {
    const links = await readCalculusLinkedDocuments(config, source.id, deadline);
    const expectedLinks = links.filter((link) => link.type === linkType);
    if (expectedLinks.length > 1 || links.length !== expectedLinks.length)
      return requireReview("Calculus ima neočekivane ili višestruke vezane dokumente. Potrebna je ručna provera.");
    const id = expectedLinks[0]?.id;
    if (savedId && id !== savedId) return requireReview("Sačuvani ID vezanog dokumenta više nije potvrđen u Calculusu.");
    if (number && expectedLinks[0]?.number !== number) return requireReview("Broj vezanog dokumenta nije potvrđen u Calculusu.");
    return id;
  }
  let id = await linkedId();
  if (!id) {
    if (job.write_pending || job.write_step === formStep || job.write_step === "post")
      return requireReview("Ishod formiranja vezanog dokumenta nije potvrđen. Ne šaljite ponovo bez ručne provere.");
    if (prohibitWrite) return requireReview("Fiskalizovana faktura se samo proverava. Vezani dokument nije potvrđen.");
    await checkSource();
    if (await linkedId()) return requireReview("U međuvremenu je formiran vezani dokument. Proverite ga pre nastavka.");
    await journal.start(formStep);
    const response = (await callCalculus(config, "FormMagDokPoProdDok", { iddok: source.id, prof: "N" }, { deadline })).trim();
    if (response !== "OK") return requireReview("Calculus nije potvrdio formiranje vezanog dokumenta. Proverite postojeće dokumente pre ponavljanja.");
    id = await linkedId();
    if (!id) return requireReview("Formiranje je prijavljeno, ali ID vezanog dokumenta još nije potvrđen.");
  }
  // The source link anchors the returned ID even if subsequent detail reads fail.
  await journal.save(related ? { p_related_document_id: id } : { p_document_id: id });
  let movement = await readMovement(config, id, prefix, date, warehouse, expected, deadline);
  if (!related && movement.row.EkstDok1 !== source.row.EkstDok1) return requireReview("Otpremnica nema potvrđenu referencu fakture.");
  const patch: Checkpoint = related
    ? { p_related_document_id: id, p_related_document_number: movement.number }
    : { p_document_id: id, p_document_number: movement.number };
  if (mode === "draft") {
    // A linked OTP may already exist, or Form may have succeeded before a lost response.
    // Require a stable, untouched pair. Never post, unlink, delete or replace either document.
    if (prohibitWrite || !untouched(movement) || (job.document_number && job.document_number !== movement.number))
      return requireReview("Otpremnica nije potvrđena kao neproknjižen nacrt uz nefiskalizovanu fakturu.");
    await checkSource();
    if (await linkedId(movement.number) !== id) return requireReview("Veza otpremnice i fakture se promenila.");
    const links = await readCalculusLinkedDocuments(config, id, deadline);
    if (links.length > 1 || links.some((link) => link.id !== source.id || link.number !== source.number))
      return requireReview("Otpremnica ima neočekivane vezane dokumente. Proverite ih u Calculusu.");
    const verified = await readMovement(config, id, prefix, date, warehouse, expected, deadline);
    if (!untouched(verified) || verified.number !== movement.number || verified.row.EkstDok1 !== source.row.EkstDok1)
      return requireReview("Nacrt otpremnice je promenjen tokom provere. Proverite dokument u Calculusu.");
    if (job.write_pending) await journal.confirm(formStep, patch);
    else await journal.save(patch);
    return "draft" as const;
  }
  if (job.write_pending && job.write_step === formStep) await journal.confirm(formStep, patch);
  else await journal.save(patch);
  if (movement.row.ProkMag === "P") {
    if (job.write_pending && job.write_step === "post") await journal.confirm("post");
    if (job.write_pending) return requireReview("Korak upisa nije potvrđen iako je vezani dokument proknjižen.");
    return "posted" as const;
  }
  if (job.write_pending) return requireReview("Ishod knjiženja nije potvrđen. Potrebna je ručna provera stanja dokumenta.");
  if (prohibitWrite) return requireReview("Fiskalizovana faktura ima neproknjiženu otpremnicu. Obratite se knjigovođi.");
  if (job.write_step !== formStep) return requireReview("Postojeći nacrt nije formiran ovim prenosom. Knjiženje zahteva ručnu proveru.");
  if (!untouched(movement)) return requireReview("Vezani dokument nije potvrđen kao neproknjižen nacrt.");
  await checkSource();
  if (await linkedId() !== id) return requireReview("Veza dokumenta se promenila pre knjiženja.");
  const beforePosting = await readMovement(config, id, prefix, date, warehouse, expected, deadline);
  if (!untouched(beforePosting) || beforePosting.number !== movement.number || (!related && beforePosting.row.EkstDok1 !== source.row.EkstDok1))
    return requireReview("Vezani dokument je promenjen pre knjiženja. Potrebna je ručna provera.");
  await journal.start("post");
  const response = (await callCalculus(config, "KnjizenjeOperDok", { kljuc: id, proknjizen: "P", magknj: "M" }, { deadline })).trim();
  if (response !== "USPEŠNO ZAVRŠENO") return requireReview(/(?:bi[cć]e|[cć]e biti) u minusu/i.test(response)
    ? "Calculus je prijavio da će artikal biti u minusu. Proverite lager i datum knjiženja."
    : "Calculus nije potvrdio magacinsko knjiženje. Proverite dokument pre ponavljanja.");
  if (await linkedId() !== id) return requireReview("Veza dokumenta nije potvrđena posle knjiženja.");
  movement = await readMovement(config, id, prefix, date, warehouse, expected, deadline);
  if (movement.row.ProkMag !== "P") return requireReview("Magacinsko knjiženje još nije potvrđeno u Calculusu.");
  await journal.confirm("post", related ? { p_related_document_number: movement.number } : { p_document_number: movement.number });
  return "posted" as const;
}
async function runReceipt(config: CalculusConfig, job: FulfillmentJob, input: ReceiptSnapshot, journal: Ledger, deadline: number) {
  const purchase = calculusPurchaseSettings.safeParse(config.settings.purchase).data;
  const supplier = purchase && Object.hasOwn(purchase.suppliers, input.supplier) ? purchase.suppliers[input.supplier] : null;
  if (!purchase || !supplier || input.id !== job.target_id || !input.lines.length)
    return requireReview("Podešavanja za automatsku ulaznu kalkulaciju dobavljača nisu potvrđena.");
  confirmMode(job, purchase.mode);
  const headerStep = purchase.mode === "draft" ? "draft:header" : "header";
  const linePrefix = purchase.mode === "draft" ? "draft:line:" : "line:";
  if (!input.invoiceNumber.trim() || !input.invoiceDate)
    return requireReview("Pre prenosa dopunite broj i datum računa dobavljača.");
  const received = day(input.receivedOn), invoiced = day(input.invoiceDate);
  const date = purchase.dateSource === "receipt" ? received : invoiced;
  if (received > localDay() || invoiced > localDay()) return requireReview("Datum prijema ili računa dobavljača je u budućnosti.");
  const warehouse = await resolveCalculusWarehouse(config, deadline);
  const customer = confirmedCalculusRows(await callCalculus(config, "PodaciKomitenta", { ID: supplier.customerId }, { deadline }));
  if (customer.length !== 1 || customer[0].ID !== supplier.customerId || customer[0].nekoristise === "D")
    return requireReview("Dobavljač nije jednoznačno potvrđen u Calculusu.");
  const articles = await resolveArticles(config, input.lines, deadline);
  const expected = combineLines(input.lines.map((item) => {
    const article = articles.get(item.productId)!;
    const gross = cents(item.salePriceGross);
    return { ...article, quantity: units(item.quantity), gross, net: netPrice(gross, article.tax, purchase.taxRates), cost: cents(item.unitCostNet) };
  }));
  const reference = `MOBITOK-PR-${input.id}`;
  let id = job.document_id;
  if (!id) {
    if (job.write_started || job.write_pending) return requireReview("ID ulazne kalkulacije nije sačuvan posle pokušaja upisa. Pronađite dokument po referenci prijema i uskladite ručno.");
    await journal.start(headerStep);
    id = await insertId(config, "UbaciZagDokID", {
      vrstadokumenta: purchase.documentType, datum: date, datumprometa: date, komitentID: supplier.customerId,
      magacinID: config.settings.warehouseId, kreatorID: config.settings.creatorId, valuta: config.settings.currencyCode,
      ekstdok1: input.invoiceNumber, ekstdok2: input.orderReference, ekstdok3: reference,
      status: "B", prokmag: "N", prokknj: "N", zavrsen: "N", tarifa: "M",
      napomena: `Prijem MOBITOK ${input.id}`,
    }, deadline);
    // Save the acknowledged ID before any additional read or external write.
    await journal.save({ p_document_id: id });
  }
  const confirmHeader = async () => {
    const doc = await readDocument(config, id, deadline);
    if (doc.prefix !== purchase.documentType || doc.row.EkstDok3 !== reference || doc.date !== date ||
      doc.row.EkstDok1 !== input.invoiceNumber || (doc.row.EkstDok2 ?? "") !== input.orderReference ||
      doc.row.KomitentID !== supplier.customerId || (job.document_number && doc.number !== job.document_number))
      return requireReview("ID ulazne kalkulacije ne odgovara referenci i datumu prijema.");
    confirmWarehouse(doc, warehouse.code);
    return doc;
  };
  let document = await confirmHeader();
  if (job.write_pending && job.write_step === headerStep) await journal.confirm(headerStep, { p_document_number: document.number });
  else await journal.save({ p_document_number: document.number });
  let observed = verifyLines(await readLines(config, id, deadline), expected, warehouse.code, { subset: true });
  // The deterministic line sequence is persisted separately from the acknowledged header ID.
  // An absent line after an interrupted request is ambiguous, never retried automatically.
  if (job.write_step?.startsWith(linePrefix)) {
    const index = Number(job.write_step.slice(linePrefix.length));
    if (!Number.isInteger(index) || index < 0 || index >= expected.length || observed.size !== index + 1 ||
      expected.slice(0, index + 1).some((line) => !observed.has(line.code)))
      return requireReview("Ishod prethodnog upisa stavke nije potvrđen. Proverite stavke ulazne kalkulacije.");
    if (job.write_pending) await journal.confirm(job.write_step);
  }
  if (observed.size < expected.length) {
    const previousStep = observed.size === 0 ? headerStep : linePrefix + (observed.size - 1);
    if (job.write_pending || job.write_step !== previousStep || !job.write_started || !untouched(document) ||
      expected.slice(0, observed.size).some((line) => !observed.has(line.code)))
      return requireReview("Postojeća ulazna kalkulacija nije potvrđen nacrt sa očekivanim stavkama.");
    for (let index = observed.size; index < expected.length; index++) {
      // The accountant may have linked, edited or posted the draft between two SOAP calls.
      if (!untouched(await confirmHeader()) || (await readCalculusLinkedDocuments(config, id, deadline)).length)
        return requireReview("Ulazna kalkulacija je izmenjena ili ima vezane dokumente. Proverite je u Calculusu.");
      const current = verifyLines(await readLines(config, id, deadline), expected, warehouse.code, { subset: true });
      if (current.size !== index || expected.slice(0, index).some((item) => !current.has(item.code)))
        return requireReview("Stavke su se promenile pre upisa. Proverite ulaznu kalkulaciju u Calculusu.");
      const line = expected[index];
      await journal.start(linePrefix + index);
      await insertId(config, "UbaciStavDok", {
        kljucdok: id, magacin: warehouse.code, artusl: "A", sifartusl: line.code, nazartusl: line.name, tarifa: line.tax,
        kolicina: String(line.quantity), nabcena: amount(line.cost!), vpcena: amount(line.net), mpcena: amount(line.gross),
      }, deadline);
      observed = verifyLines(await readLines(config, id, deadline), expected, warehouse.code, { subset: true });
      if (observed.size !== index + 1 || expected.slice(0, index + 1).some((item) => !observed.has(item.code)))
        return requireReview("Upisana stavka nije potvrđena sa očekivanim količinama i cenama.");
      await journal.confirm(linePrefix + index);
    }
  }
  verifyLines(await readLines(config, id, deadline), expected, warehouse.code);
  document = await confirmHeader();
  if (purchase.mode === "draft") {
    if (job.write_pending || job.related_document_id || (await readCalculusLinkedDocuments(config, id, deadline)).length || !untouched(document))
      return requireReview("Postojeća kalkulacija zahteva proveru vezanih dokumenata i knjiženja.");
    return "draft" as const;
  }
  const checkSource = async () => {
    const doc = await confirmHeader();
    if (!untouched(doc)) requireReview("Ulazna kalkulacija više nije potvrđena kao neproknjižen nacrt.");
    verifyLines(await readLines(config, id, deadline), expected, warehouse.code);
  };
  return processMovement({ config, job, journal, source: document, prefix: "PRE", mode: purchase.mode, date,
    warehouse: warehouse.code, expected, prohibitWrite: false, checkSource, deadline });
}

async function runPacking(config: CalculusConfig, job: FulfillmentJob, input: PackingSnapshot, journal: Ledger, deadline: number, recordFiscal: RecordFiscal) {
  const packing = calculusPackingSettings.safeParse(config.settings.packing).data;
  if (!packing) return requireReview("Pravila datuma, načina formiranja i lagera za otpremnicu nisu potvrđena.");
  confirmMode(job, packing.mode);
  const warehouse = await resolveCalculusWarehouse(config, deadline);
  const articles = await resolveArticles(config, input.articles, deadline);
  const codes = Object.fromEntries(articles.entries());
  const prepared = prepareCalculusDraft(input.order, config.settings, codes);
  const expected = combineLines(prepared.lines.map((line) => {
    const tax = line.tarifa ?? "";
    const gross = cents(line.mpcena);
    return { code: line.sifartusl, name: line.name, tax, quantity: units(line.kolicina), gross, net: netPrice(gross, tax, packing.taxRates), cost: null };
  }));
  const merchandise = expected.filter((line) => line.code !== config.settings.delivery.code);
  if (!merchandise.length || (prepared.lines.some((line) => line.artusl === "A" && line.sifartusl === config.settings.delivery.code)))
    return requireReview("Šifra robe i usluge dostave se ne mogu jednoznačno razdvojiti.");
  const sourceDocumentId = input.sourceDocumentId;
  const confirmSource = async () => {
    const fa = await readDocument(config, sourceDocumentId, deadline);
    if (fa.prefix !== prepared.header.vrstadokumenta || fa.row.EkstDok1 !== input.order.reference || !fa.fiscalKnown)
      return requireReview("Faktura i njena fiskalna evidencija nisu potvrđene za porudžbinu.");
    if (fa.row.BrojFiskala) await recordFiscal({ documentId: fa.id, documentNumber: fa.number, fiscalNumber: fa.row.BrojFiskala });
    confirmWarehouse(fa, warehouse.code);
    verifyLines(await readLines(config, fa.id, deadline), expected, warehouse.code, { combine: true });
    return fa;
  };
  const source = await confirmSource();
  const date = packing.formDateSource === "fa" ? source.date : day(input.packedOn);
  if (date < day(input.latestReceiptDate) || date > localDay())
    return requireReview("Datum otpremnice prethodi potvrđenom prijemu robe ili je u budućnosti. Knjiženje bi moglo dovesti do minusa.");
  const prohibitWrite = input.locallyFiscalized || !!source.row.BrojFiskala;
  const checkSource = async () => {
    const fa = await confirmSource();
    if (input.locallyFiscalized || fa.row.BrojFiskala || !untouched(fa) || fa.date !== source.date ||
      fa.number !== source.number || fa.row.KomitentID !== source.row.KomitentID)
      return requireReview("Faktura je fiskalizovana ili više nije potvrđen neproknjižen nacrt. Potrebna je ručna provera otpremnice.");
    if (packing.formDateSource === "packing" && localDay() !== day(input.packedOn) && !(await readCalculusLinkedDocuments(config, source.id, deadline)).some((link) => link.type === "MIEOTPREM"))
      return requireReview("Dan pakovanja je prošao i datum nove otpremnice nije potvrđen.");
  };
  return processMovement({ config, job, journal, source, prefix: "OTP", mode: packing.mode, date, warehouse: warehouse.code,
    expected: merchandise, prohibitWrite, checkSource, deadline });
}

/** Execute only a durably leased job using a supplied immutable snapshot and checkpoint implementation. */
export async function executeCalculusFulfillmentJob(config: CalculusConfig, job: FulfillmentJob, input: FulfillmentSnapshot, persist: Persist, deadline: number, recordFiscal: RecordFiscal = async () => {}) {
  if (job.kind !== input.kind) return requireReview("Vrsta zaduženja za Calculus nije potvrđena.");
  confirmConnection(config);
  const journal = ledger(job, persist, deadline);
  return input.kind === "ukm" ? runReceipt(config, job, input, journal, deadline) : runPacking(config, job, input, journal, deadline, recordFiscal);
}

const dbMoney = z.union([z.string(), z.number()]);
const dbItem = z.object({ id: z.string().uuid(), product_id: z.string(), supplier_sku: z.string().nullable(), quantity: z.number().int().positive(),
  unit_price: dbMoney, line_total: dbMoney, name: z.string().optional() });
const receiptSchema = z.object({ id: z.string().uuid(), supplier: z.string(), supplier_invoice_number: z.string(),
  supplier_invoice_date: z.string().nullable(), supplier_order_reference: z.string(), received_on: z.string(), calculus_state: z.literal("sending") });
const receiptLineSchema = z.object({ quantity: z.number().int().positive(), supplier_sku: z.string(), unit_cost_net: dbMoney.nullable(),
  sale_price_gross: dbMoney, order_items: z.object({ product_id: z.string() }) });
const packingOrderSchema = z.object({ reference: z.string(), payment_method: z.string(), payment_status: z.string(), status: z.string(), demo: z.boolean(), currency: z.string(),
  total: dbMoney, discount_percent: dbMoney, delivery_fee_snapshot: dbMoney, payable_total: dbMoney, order_items: z.array(dbItem).min(1) });
const packingFulfillmentSchema = z.object({ stage: z.enum(["packed", "fiscalized", "label_created"]), packed_at: z.string().min(1),
  otp_state: z.literal("sending"), fiscal_number: z.string().nullable() });
const packingExportSchema = z.object({ state: z.literal("exported"), document_id: z.string().regex(/^[1-9]\d{0,9}$/) });
const receivedLineSchema = z.object({ order_item_id: z.string().uuid(), quantity: z.number().int().positive(), supplier_receipts: z.object({
  calculus_state: z.string(), received_on: z.string(), supplier_invoice_date: z.string().nullable(), calculus_document_id: z.string().nullable(),
  calculus_receipt_id: z.string().nullable() }) });
function dbFor(deadline: number) {
  return getAdminClient(AbortSignal.timeout(Math.max(1, Math.min(5_000, deadline - Date.now()))));
}
async function applyMappings<T extends FulfillmentArticleSnapshot>(items: T[], deadline: number) {
  const productIds = [...new Set(items.map((item) => item.productId))];
  const mappings = new Map<string, { article_code: string; tax_code: string | null }>();
  for (let offset = 0; offset < productIds.length; offset += 100) {
    const { data, error } = await dbFor(deadline).from("calculus_article_mappings").select("product_id,article_code,tax_code")
      .in("product_id", productIds.slice(offset, offset + 100)).gte("updated_at", CALCULUS_MANUAL_MAPPINGS_SINCE);
    if (error) throw new Error("Calculus mapping ledger unavailable");
    for (const row of data ?? []) mappings.set(row.product_id, row);
  }
  return items.map((item) => {
    const mapped = mappings.get(item.productId);
    return mapped ? { ...item, mappedCode: mapped.article_code, mappedTax: mapped.tax_code } : item;
  });
}
async function loadSnapshot(job: FulfillmentJob, deadline: number): Promise<FulfillmentSnapshot> {
  if (job.kind === "ukm") {
    const [headerResult, linesResult] = await Promise.all([
      dbFor(deadline).from("supplier_receipts").select("id,supplier,supplier_invoice_number,supplier_invoice_date,supplier_order_reference,received_on,calculus_state").eq("id", job.target_id).maybeSingle(),
      dbFor(deadline).from("supplier_receipt_items").select("supplier_sku,quantity,unit_cost_net,sale_price_gross,order_items!inner(product_id)").eq("receipt_id", job.target_id).limit(501),
    ]);
    if (headerResult.error || linesResult.error) throw new Error("Supplier receipt ledger unavailable");
    const header = receiptSchema.parse(headerResult.data);
    const receiptLines = z.array(receiptLineSchema).min(1).max(500).parse(linesResult.data);
    const lines = await applyMappings(receiptLines.map((item) => ({ productId: item.order_items.product_id, supplierSku: item.supplier_sku,
      quantity: item.quantity, unitCostNet: item.unit_cost_net, salePriceGross: item.sale_price_gross })), deadline);
    return { kind: "ukm", id: header.id, supplier: header.supplier, invoiceNumber: header.supplier_invoice_number,
      invoiceDate: header.supplier_invoice_date, orderReference: header.supplier_order_reference, receivedOn: header.received_on, lines };
  }
  const [orderResult, fulfillmentResult, exportResult] = await Promise.all([
    dbFor(deadline).from("orders").select("reference,payment_method,payment_status,status,demo,currency,total,discount_percent,delivery_fee_snapshot,payable_total,order_items(id,product_id,supplier_sku,quantity,unit_price,line_total,name)").eq("id", job.target_id).maybeSingle(),
    dbFor(deadline).from("order_fulfillments").select("stage,packed_at,otp_state,fiscal_number").eq("order_id", job.target_id).maybeSingle(),
    dbFor(deadline).from("calculus_order_exports").select("state,document_id").eq("order_id", job.target_id).maybeSingle(),
  ]);
  if (orderResult.error || fulfillmentResult.error || exportResult.error) throw new Error("Packing ledger unavailable");
  const order = packingOrderSchema.parse(orderResult.data);
  const fulfillment = packingFulfillmentSchema.parse(fulfillmentResult.data);
  const exported = packingExportSchema.parse(exportResult.data);
  const paymentEligible = (order.payment_method === "cod" && ["unpaid", "paid"].includes(order.payment_status)) ||
    (order.payment_method === "card" && ["authorized", "paid"].includes(order.payment_status)) ||
    (order.payment_method === "ips_qr" && order.payment_status === "paid");
  if (order.demo || order.currency !== "RSD" || !["received", "reviewing"].includes(order.status) || !paymentEligible)
    return requireReview("Status stvarne porudžbine ili plaćanja nije potvrđen za otpremu.");
  const receiptResult = await dbFor(deadline).from("supplier_receipt_items")
    .select("order_item_id,quantity,supplier_receipts!inner(calculus_state,received_on,supplier_invoice_date,calculus_document_id,calculus_receipt_id)")
    .in("order_item_id", order.order_items.map((item) => item.id)).limit(1001);
  if (receiptResult.error) throw new Error("Receipt evidence unavailable");
  const receipts = z.array(receivedLineSchema).max(1000).parse(receiptResult.data);
  const totals = new Map<string, number>();
  let latestReceiptDate = "";
  for (const line of receipts) {
    const receipt = line.supplier_receipts;
    if (!(["posted", "manual"].includes(receipt.calculus_state)) ||
      (receipt.calculus_state === "posted" && (!validId(receipt.calculus_document_id) || !validId(receipt.calculus_receipt_id))))
      return requireReview("Prijem robe još nije potvrđen kao proknjižen ili ručno evidentiran u Calculusu.");
    latestReceiptDate = [latestReceiptDate, day(receipt.received_on), receipt.supplier_invoice_date ? day(receipt.supplier_invoice_date) : ""].sort().at(-1)!;
    totals.set(line.order_item_id, (totals.get(line.order_item_id) ?? 0) + line.quantity);
  }
  if (!latestReceiptDate || order.order_items.some((item) => totals.get(item.id) !== item.quantity))
    return requireReview("Za otpremnicu nedostaje potvrđen prijem svih količina robe.");
  const packed = new Date(fulfillment.packed_at);
  if (Number.isNaN(packed.valueOf())) return requireReview("Datum pakovanja nije ispravan.");
  const articles = await applyMappings(order.order_items.map((item) => ({ productId: item.product_id, supplierSku: item.supplier_sku })), deadline);
  return { kind: "otp", sourceDocumentId: exported.document_id, packedOn: localDay(packed), latestReceiptDate,
    locallyFiscalized: !!fulfillment.fiscal_number, articles, order };
}

/** Scheduled worker. Database flags are locked in the lease and again before each external write. */
export async function processCalculusFulfillmentJobs(kind: Kind, limit = 1, config?: CalculusConfig, deadline = Date.now() + 120_000) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 5 || deadline - Date.now() < 15_000) return 0;
  const flag = kind === "ukm" ? "receipts_enabled" : "packing_enabled";
  const { data: settings, error: settingsError } = await dbFor(deadline).from("calculus_transfer_settings").select("receipts_enabled,packing_enabled").eq("id", true).maybeSingle();
  if (settingsError) throw new Error("Calculus fulfillment settings unavailable");
  if (!settings || settings[flag] !== true) return 0;
  config ??= loadCalculusDraftConfig();
  confirmConnection(config);
  if (kind === "ukm" ? !config.settings.purchase : !config.settings.packing) throw new Error("Calculus fulfillment prerequisites unavailable");
  const workDeadline = deadline - 6_000;
  let completed = 0;
  for (let index = 0; index < limit && deadline - Date.now() >= 15_000; index++) {
    const { data, error } = await dbFor(deadline).rpc("lease_calculus_job", { p_kind: kind });
    if (error) throw new Error("Calculus fulfillment lease unavailable");
    if (!data) break;
    const job = jobSchema.parse(data);
    if (job.kind !== kind) throw new Error("Unexpected Calculus fulfillment job kind");
    const common = { p_id: job.id, p_lease_token: job.lease_token };
    let finish: { p_state: "completed" | "pending" | "blocked"; p_target_state?: "draft" | "posted"; p_error?: string; p_retry_seconds?: number };
    try {
      const input = await loadSnapshot(job, workDeadline);
      const targetState = await executeCalculusFulfillmentJob(config, job, input, async (patch) => {
        const result = await dbFor(workDeadline).rpc("checkpoint_calculus_job", { ...common, ...patch });
        if (result.error || result.data !== true) throw new Error("Calculus fulfillment checkpoint unavailable");
      }, workDeadline, async (evidence) => {
        const result = await dbFor(workDeadline).rpc("record_calculus_fiscal_check", { p_order_id: job.target_id,
          p_document_id: evidence.documentId, p_document_number: evidence.documentNumber, p_number: evidence.fiscalNumber });
        if (result.error || !result.data) throw new Error("Calculus fiscal evidence ledger unavailable");
      });
      finish = { p_state: "completed", p_target_state: targetState };
    } catch (error) {
      const definitive = error instanceof ReviewRequired || error instanceof z.ZodError || error instanceof HttpError && error.status < 500;
      const message = error instanceof ReviewRequired ? error.message : (error instanceof z.ZodError || error instanceof HttpError && error.status < 500)
        ? "Sačuvani podaci za Calculus nisu potpuni. Potrebna je ručna provera."
        : job.write_started ? "Ishod upisa u Calculus nije potvrđen. Potrebna je provera postojećeg dokumenta."
          : "Calculus ili evidencija prodavnice trenutno nisu dostupni.";
      finish = !job.write_started && !definitive && job.attempt_count < 3
        ? { p_state: "pending", p_error: message, p_retry_seconds: 300 * job.attempt_count }
        : { p_state: "blocked", p_error: message };
    }
    const result = await dbFor(deadline).rpc("finish_calculus_job", { ...common, ...finish });
    if (result.error || result.data !== true) throw new Error("Calculus fulfillment completion unavailable");
    if (finish.p_state === "completed") completed++;
  }
  return completed;
}
