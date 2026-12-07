import { revalidateTag, unstable_cache } from "next/cache";
import { cache } from "react";
import { requestWithDeadline } from "../request-deadline";
import { DEFAULT_SITE_CONTENT, isOrderQuantityLimit, type AdminSiteContent, type SiteContent } from "../site-content";
import { siteContentSchema } from "../site-content-schema";
import { configuredSupabaseUrl } from "../supabase-config";
import { getAdminClient, HttpError } from "./supabase";

const CACHE_TAG = "published-site-content";
const NO_STORE = { "Cache-Control": "no-store" };

async function fetchPublicSiteContent(): Promise<unknown> {
  const origin = configuredSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NODE_ENV);
  const apiKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!origin || !apiKey) throw new Error("Public site content is not configured");
  const response = await fetch(`${origin}/rest/v1/site_content?select=content&limit=1`, {
    headers: { apikey: apiKey, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok) throw new Error("Public site content is unavailable");
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error("Invalid public site content response");
  if (!rows.length) return null;
  if (!rows[0] || typeof rows[0] !== "object" || !("content" in rows[0])) throw new Error("Invalid site content row");
  return rows[0].content;
}

async function readPublicSiteContent(): Promise<SiteContent> {
  try {
    const result = siteContentSchema.safeParse(await fetchPublicSiteContent());
    return result.success ? result.data : DEFAULT_SITE_CONTENT;
  } catch {
    return DEFAULT_SITE_CONTENT;
  }
}

/** Checkout must use the latest saved limit, even while a browser has an older page open. */
export async function readCheckoutQuantityLimit(): Promise<number | undefined> {
  try {
    const content = await fetchPublicSiteContent();
    if (content === null) return undefined;
    if (typeof content !== "object" || !content || Array.isArray(content)) throw new Error("Invalid site content");
    if (!("maxOrderQuantity" in content)) return undefined;
    if (!isOrderQuantityLimit(content.maxOrderQuantity)) throw new Error("Invalid order quantity limit");
    return content.maxOrderQuantity;
  } catch {
    throw new HttpError(503, "Ograničenje količine trenutno nije dostupno. Pokušajte ponovo.");
  }
}

// Cache the validated result, including the built-in content on a database error.
// Caching the raw fetch could hold on to an expired success through an outage.
export const loadPublicSiteContent = cache(unstable_cache(readPublicSiteContent, [CACHE_TAG], {
  revalidate: 45,
  tags: [CACHE_TAG],
}));

function siteDatabaseError(code: string) {
  switch (code) {
    case "SITE_ADMIN_REQUIRED": return new HttpError(403, "Ova stranica je dostupna administratoru prodavnice.");
    case "SITE_REVISION_CONFLICT": return new HttpError(409, "Sadržaj je u međuvremenu promenjen. Učitajte najnoviju verziju i ponovite izmenu.");
    case "SITE_VERSION_MISSING": return new HttpError(409, "Ova verzija više nije dostupna za vraćanje.");
    case "SITE_MEDIA_MISSING": return new HttpError(400, "Izabrana slika više nije dostupna. Otpremite je ponovo.");
    case "SITE_CONTENT_INVALID": return new HttpError(400, "Proverite unete podatke.");
    case "SITE_MEDIA_PROJECT_FULL": return new HttpError(413, "Prostor prodavnice za slike je pun. Obratite se administratoru sistema.");
    case "SITE_MEDIA_FULL": return new HttpError(413, "Dostignuto je ograničenje prostora za slike banera.");
    case "SITE_MEDIA_USAGE_UNKNOWN": return new HttpError(503, "Trenutno ne možemo da proverimo slobodan prostor za slike.");
    default: return new HttpError(503, "Sadržaj sajta trenutno nije dostupan. Pokušajte ponovo.");
  }
}

export async function siteContentRpc<T>(name: string, args: Record<string, unknown>, parent?: AbortSignal): Promise<T> {
  const { data, error } = await requestWithDeadline(
    (signal) => getAdminClient(signal).rpc(name, args),
    { timeoutMs: 6_000, signal: parent },
  ).catch(() => { throw siteDatabaseError(""); });
  if (error) {
    if (!error.message.startsWith("SITE_")) console.error("site content database", name, error.code);
    throw siteDatabaseError(error.message);
  }
  return data as T;
}

type SiteContentState = Omit<AdminSiteContent, "content"> & { content: unknown };

function stateResponse(value: SiteContentState | null) {
  if (!value || typeof value.revision !== "number" || !Array.isArray(value.history) || !value.storage) throw siteDatabaseError("");
  const result = siteContentSchema.safeParse(value.content ?? DEFAULT_SITE_CONTENT);
  if (!result.success) throw siteDatabaseError("");
  return Response.json({ ...value, content: result.data } satisfies AdminSiteContent, { headers: NO_STORE });
}

export async function readAdminSiteContent(actorId: string, signal: AbortSignal) {
  const value = await siteContentRpc<SiteContentState>("admin_site_content_state", { p_actor: actorId }, signal);
  return stateResponse(value);
}

export async function publishAdminSiteContent(
  actorId: string,
  revision: number,
  change: { content: SiteContent } | { targetRevision: number },
  signal: AbortSignal,
) {
  const value = await siteContentRpc<SiteContentState>("publish_site_content", {
    p_actor: actorId,
    p_revision: revision,
    p_content: "content" in change ? change.content : null,
    p_initial: revision === 0 ? DEFAULT_SITE_CONTENT : null,
    p_target_revision: "targetRevision" in change ? change.targetRevision : null,
  }, signal);
  try {
    revalidateTag(CACHE_TAG, { expire: 0 });
  } catch {
    // A successful publication still refreshes through the time-based cache.
    console.error("site content cache invalidation failed");
  }
  return stateResponse(value);
}
