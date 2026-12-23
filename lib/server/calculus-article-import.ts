import { z } from "zod";
import {
  calculusCodeUsable, callCalculus, confirmedCalculusRows, loadCalculusDraftConfig,
  type CalculusArticle, type CalculusConfig,
} from "./calculus";
import { ARTICLE_UNIT, cleanArticleName, DEFAULT_TAX_CODE } from "./calculus-articles";
import { getAdminClient, HttpError } from "./supabase";

// Enters missing articles in Calculus with the same fields as the import file: supplier
// code, name, receipt name, unit and tax rate. Prices, quantities and barcodes are left
// out, and an existing article is never changed.

type Source = "order" | "nightly";
// "refused": a write that Calculus did not confirm; "review": staff must settle the code.
type Outcome =
  | { state: "added" | "existing"; article: CalculusArticle }
  | { state: "review" | "refused" | "busy"; issue: string };
const importRow = z.object({ state: z.string(), attempts: z.number().int(), updated_at: z.string() });
const candidatesSchema = z.object({
  total: z.number().int(), items: z.array(z.object({ code: z.string(), name: z.string().nullable() })),
});
const RETRY_AFTER_MS = 3_600_000;
const MAX_ATTEMPTS = 3;
const unavailable = "Evidencija unosa artikala u Calculus trenutno nije dostupna.";
const imports = () => getAdminClient(AbortSignal.timeout(4000)).from("calculus_article_imports");
const clip = (value: string, max: number) => value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);

export async function calculusArticleImportEnabled() {
  const { data, error } = await getAdminClient(AbortSignal.timeout(4000))
    .from("calculus_transfer_settings").select("article_import_enabled").eq("id", true).maybeSingle();
  if (error) throw new HttpError(503, unavailable);
  return data?.article_import_enabled === true;
}

// Calculus compares codes without case, so every returned row matters: a similar
// code must be reviewed by staff instead of getting a second article.
async function readDirectory(config: CalculusConfig, code: string, deadline: number) {
  const rows = confirmedCalculusRows(await callCalculus(config, "PodaciArtikla", { sifra: code }, { deadline, timeout: 20_000 }))
    .filter((row) => row.sifra);
  if (!rows.length) return null;
  const row = rows.find((candidate) => candidate.sifra === code);
  if (!row) return { issue: `U Calculusu već postoji slična šifra ${clip(rows[0].sifra, 60)}.` };
  if (row.nekoristise === "D") return { issue: "Artikal je u Calculusu označen da se ne koristi." };
  if (!row.pdvstopa) return { issue: "Artikal u Calculusu nema poresku stopu." };
  return {
    id: /^[1-9]\d{0,9}$/.test(row.artikalID ?? "") ? row.artikalID : null,
    article: { code, name: clip(row.naziv ?? "", 200) || code, tax: row.pdvstopa } satisfies CalculusArticle,
  };
}

// The primary key lets one worker write a code. An unsettled code can be tried again
// after an hour, when the directory already shows whether the earlier write succeeded.
async function claim(code: string, source: Source) {
  const { error } = await imports().insert({ code, source, state: "sending" });
  if (!error) return true;
  if (error.code !== "23505") throw new HttpError(503, unavailable);
  const { data, error: readError } = await imports().select("state,attempts,updated_at").eq("code", code).maybeSingle();
  if (readError || !data) throw new HttpError(503, unavailable);
  const row = importRow.parse(data);
  if (Date.now() - Date.parse(row.updated_at) < RETRY_AFTER_MS) return false;
  const { data: renewed, error: renewError } = await imports()
    .update({ state: "sending", source, issue: null, attempts: row.attempts + 1, updated_at: new Date().toISOString() })
    .eq("code", code).eq("updated_at", row.updated_at).select("code").maybeSingle();
  if (renewError) throw new HttpError(503, unavailable);
  return Boolean(renewed);
}

async function settle(code: string, source: Source, values: {
  state: "done" | "review"; inserted?: boolean; article_id?: string | null; issue?: string | null; attempts?: number;
}) {
  const { error } = await imports().upsert(
    { code, source, issue: null, ...values, updated_at: new Date().toISOString() }, { onConflict: "code" });
  if (error) throw new HttpError(503, unavailable);
}

export async function addCalculusArticle(
  config: CalculusConfig, input: { code: string; name: unknown }, source: Source, deadline: number,
): Promise<Outcome> {
  const { code } = input;
  const name = cleanArticleName(input.name);
  // A code that needs staff leaves the nightly list, so it cannot hold up the others.
  const review = async (issue: string, written: { inserted?: boolean; article_id?: string | null } = {}): Promise<Outcome> => {
    await settle(code, source, { state: "review", issue, attempts: MAX_ATTEMPTS, ...written });
    return { state: "review", issue };
  };
  if (!calculusCodeUsable(code)) return review("Šifra ima znakove koje Calculus ne prima.");
  if (!name) return review("Artikal nema ispravan naziv.");
  const present = await readDirectory(config, code, deadline);
  if (present?.article) {
    if (source === "nightly") await settle(code, source, { state: "done", article_id: present.id });
    return { state: "existing", article: present.article };
  }
  if (present) return review(present.issue);
  // Do not start a write that cannot be read back in time.
  if (deadline - Date.now() < 12_000) return { state: "busy", issue: "Unos nije započet zbog isteka vremena." };
  if (!await claim(code, source)) return { state: "busy", issue: "Unos ovog artikla je već pokušan. Ponovite za sat vremena." };
  const reply = await callCalculus(config, "UbaciArtUsl", {
    tip: "A", sifra: code, naziv: name, jdm: ARTICLE_UNIT, nazivukasi: name,
    mptarifa: DEFAULT_TAX_CODE, vptarifa: DEFAULT_TAX_CODE,
  }, { deadline, timeout: 15_000, maxBytes: 16_384 }).catch(() => "");
  const written = await readDirectory(config, code, Math.max(deadline, Date.now() + 8000)).catch(() => null);
  if (written?.article) {
    if (written.article.tax !== DEFAULT_TAX_CODE) {
      return review(`Artikal je unet sa poreskom stopom ${clip(written.article.tax, 20)} umesto ${DEFAULT_TAX_CODE}.`,
        { inserted: true, article_id: written.id });
    }
    await settle(code, source, { state: "done", inserted: true, article_id: written.id });
    return { state: "added", article: written.article };
  }
  const message = /^\d*$/.test(reply.trim()) ? "" : clip(reply.replace(/<[^>]*>/g, " "), 150);
  const issue = written?.issue ?? (message ? `Calculus je odbio unos: ${message}` : "Calculus nije potvrdio unos.");
  await settle(code, source, { state: "review", issue });
  return { state: "refused", issue };
}

const orderArticle = z.object({ name: z.string().nullable(), disputed: z.boolean() }).nullable();

// An ordered article that is missing in Calculus. Null keeps the existing message for
// staff; a known reason is shown on the order.
export async function addOrderedArticle(config: CalculusConfig, productId: string, code: string, deadline: number) {
  if (!await calculusArticleImportEnabled()) return null;
  const { data, error } = await getAdminClient(AbortSignal.timeout(8000))
    .rpc("calculus_article_for_order", { p_product_id: productId, p_code: code });
  if (error) throw new HttpError(503, unavailable);
  const product = orderArticle.parse(data);
  if (!product) return null;
  if (product.disputed)
    throw new HttpError(409, `Šifru ${code} ima još jedan artikal na sajtu. Unesite artikal u Calculus ručno i ponovo pošaljite porudžbinu.`);
  const outcome = await addCalculusArticle(config, { code, name: product.name }, "order", deadline);
  if ("article" in outcome) return outcome.article;
  throw new HttpError(409, `Artikal ${code} nije unet u Calculus. ${outcome.issue}`.slice(0, 240));
}

async function candidates(limit: number) {
  const { data, error } = await getAdminClient(AbortSignal.timeout(28_000))
    .rpc("calculus_article_candidates", { p_limit: limit });
  if (error) throw new HttpError(503, unavailable);
  return candidatesSchema.parse(data);
}

// Two at a time: about one second per request to a shared accounting server. Repeated
// failures stop the run, so an outage or a refused setting cannot touch the whole list.
export async function processCalculusArticles(deadline: number, limit = 200, config = loadCalculusDraftConfig()) {
  const result = { added: 0, existing: 0, review: 0, waiting: 0, stopped: false };
  if (!await calculusArticleImportEnabled()) return result;
  const { total, items } = await candidates(limit);
  let next = 0, failures = 0, handled = 0;
  const worker = async () => {
    while (next < items.length && !result.stopped && deadline - Date.now() > 25_000) {
      const item = items[next++];
      try {
        const outcome = await addCalculusArticle(config, item, "nightly", deadline);
        if (outcome.state === "busy") continue;
        handled += 1;
        result[outcome.state === "refused" ? "review" : outcome.state] += 1;
        failures = outcome.state === "refused" ? failures + 1 : 0;
      } catch (error) {
        console.warn("Calculus articles: request failed", error instanceof Error ? error.name : "");
        failures += 1;
      }
      if (failures >= 5) result.stopped = true;
    }
  };
  await Promise.all([worker(), worker()]);
  result.waiting = Math.max(0, total - handled);
  return result;
}

export type CalculusArticleImportStatus = {
  enabled: boolean; added: number; lastAddedAt: string | null; waiting: number | null;
  review: { code: string; issue: string | null }[]; reviewTotal: number;
};

export async function calculusArticleImportStatus(): Promise<CalculusArticleImportStatus> {
  const [enabled, added, review, waiting] = await Promise.all([
    calculusArticleImportEnabled(),
    imports().select("updated_at", { count: "exact" }).eq("inserted", true).order("updated_at", { ascending: false }).limit(1),
    imports().select("code,issue", { count: "exact" }).eq("state", "review").order("updated_at", { ascending: false }).limit(10),
    candidates(0).then(({ total }) => total, () => null),
  ]);
  if (added.error || review.error) throw new HttpError(503, unavailable);
  return {
    enabled, added: added.count ?? 0, lastAddedAt: added.data?.[0]?.updated_at ?? null, waiting,
    review: review.data ?? [], reviewTotal: review.count ?? 0,
  };
}

export async function setCalculusArticleImport(actorId: string, enabled: boolean) {
  const { error } = await getAdminClient(AbortSignal.timeout(5000))
    .rpc("set_calculus_article_import", { p_actor_id: actorId, p_enabled: enabled });
  if (error?.message === "CALCULUS_ADMIN_REQUIRED") throw new HttpError(403, "Potreban je administratorski pristup.");
  if (error) throw new HttpError(503, unavailable);
}
