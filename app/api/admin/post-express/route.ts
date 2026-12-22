import { z } from "zod";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { fulfillmentError } from "@/lib/server/fulfillment";
import { getAdminClient, HttpError, requireAdmin } from "@/lib/server/supabase";
import {
  belgradeDay, lastPostExpressDay, postExpressRetryInput, defaultPostExpressPreferences, postExpressInput, postExpressPreferences,
  type PostExpressState,
} from "@/lib/post-express";

export const runtime = "nodejs";
const noStore = { headers: { "Cache-Control": "private, no-store" } };

async function read(orderId: string): Promise<PostExpressState> {
  const db = getAdminClient(AbortSignal.timeout(8000));
  const [settings, job] = await Promise.all([
    db.from("post_express_connection").select("preferences,portal_verified_at,wsp_status,heartbeat_at").eq("id", true).single(),
    db.from("post_express_jobs").select("status,code,portal_reference,tracking_number,updated_at,input,fulfillment_version,order_updated_at").eq("order_id", orderId).maybeSingle(),
  ]);
  if (settings.error || job.error || !settings.data) throw new HttpError(503, "Post Express trenutno nije dostupan.");
  const parsed = postExpressPreferences.safeParse(settings.data.preferences);
  const preferences = parsed.success ? parsed.data : defaultPostExpressPreferences;
  const row = job.data;
  let retry: PostExpressState["retry"];
  if (row?.status === "failed" && row.code !== "stale" && row.code !== "uncertain" && !row.portal_reference && !row.tracking_number) {
    // The queue has one row per order. Never offer a draft after a recipient or shipment change.
    const [order, fulfillment] = await Promise.all([
      db.from("orders").select("id").eq("id", orderId).eq("updated_at", row.order_updated_at).maybeSingle(),
      db.from("order_fulfillments").select("version").eq("order_id", orderId).eq("version", row.fulfillment_version).maybeSingle(),
    ]);
    if (!order.error && order.data && !fulfillment.error && fulfillment.data) {
      retry = postExpressRetryInput(row.input, orderId, fulfillment.data.version, preferences);
    }
  }
  return {
    preferences, ...(retry ? { retry } : {}),
    portalVerifiedAt: settings.data.portal_verified_at, wspStatus: settings.data.wsp_status,
    heartbeatAt: settings.data.heartbeat_at, job: row ? {
      status: row.status, code: row.code, portal_reference: row.portal_reference,
      tracking_number: row.tracking_number, updated_at: row.updated_at,
    } : null,
  };
}

export async function GET(request: Request) {
  try {
    const actor = await requireAdmin(request);
    await rateLimit(request, "post-express-read", 90, actor.id);
    const orderId = z.uuid().safeParse(new URL(request.url).searchParams.get("orderId"));
    if (!orderId.success) throw new HttpError(400, "Izaberite porudžbinu.");
    return Response.json(await read(orderId.data), noStore);
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    await rateLimit(request, "post-express-draft", 30, actor.id);
    const body = await parseBody(request, z.union([postExpressInput, z.strictObject({
      action: z.literal("resolve_review"), orderId: z.uuid(), note: z.string().trim().min(12).max(400),
    })]), 6000);
    if ("action" in body) {
      const { error } = await getAdminClient(AbortSignal.timeout(10_000)).rpc("admin_resolve_post_express_review", {
        p_actor_id: actor.id, p_order_id: body.orderId, p_note: body.note,
      });
      if (error) fulfillmentError(error.message);
      return Response.json(await read(body.orderId), noStore);
    }
    const today = belgradeDay();
    if (body.date < today || body.date > lastPostExpressDay(today))
      throw new HttpError(400, "Izaberite današnji datum ili neki od narednih sedam dana.");
    const db = getAdminClient(AbortSignal.timeout(10_000));
    const { error } = await db.rpc("admin_queue_post_express", {
      p_actor_id: actor.id, p_order_id: body.orderId, p_version: body.version,
      p_input: body, p_save_preferences: body.savePreferences,
    });
    if (error) fulfillmentError(error.message);
    return Response.json(await read(body.orderId), noStore);
  } catch (error) { return apiError(error); }
}
