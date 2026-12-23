import { z } from "zod";
import {
  calculusTransferReady,
  inspectCalculusOrder,
  processCalculusQueue,
  removeCalculusDocument,
  transferCalculusOrder,
} from "@/lib/server/calculus-transfer";
import { loadCalculusDraftConfig, resolveCalculusWarehouse } from "@/lib/server/calculus";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { getAdminClient, HttpError, requireAdmin } from "@/lib/server/supabase";
import { after } from "next/server";
import { calculusFulfillmentSettings } from "@/lib/server/fulfillment";
import { recordInspectedFiscalEvidence } from "@/lib/server/fiscal-tracking";

export const runtime = "nodejs";
export const maxDuration = 180;

const orderSchema = z.object({ orderId: z.uuid(), action: z.enum(["send", "remove", "inspect"]).default("send") });
const settingsSchema = z.object({ automaticEnabled: z.boolean() });
const overviewSchema = z.object({
  automatic_enabled: z.boolean(),
  updated_at: z.string().nullable(),
  pending: z.number(),
  review: z.number(),
  exported: z.number(),
  cancelled_documents: z.number().optional(),
});
const noStore = { headers: { "Cache-Control": "no-store" } };
const unavailable = "Podešavanja prenosa trenutno nisu dostupna.";

async function overview() {
  const { data, error } = await getAdminClient(AbortSignal.timeout(5000)).rpc("calculus_transfer_overview");
  if (error) throw new HttpError(503, unavailable);
  const settings = overviewSchema.parse(data);
  const enabled = calculusTransferReady();
  const [warehouse, automation] = await Promise.all([
    enabled ? resolveCalculusWarehouse(loadCalculusDraftConfig(), Date.now() + 8000).catch(() => null) : null,
    calculusFulfillmentSettings().catch(() => null),
  ]);
  return {
    enabled,
    warehouse,
    settings: {
      automation,
      automaticEnabled: settings.automatic_enabled,
      updatedAt: settings.updated_at,
      counts: {
        pending: settings.pending, review: settings.review, exported: settings.exported,
        cancelledDocuments: settings.cancelled_documents ?? 0,
      },
    },
  };
}

export async function GET(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const raw = new URL(request.url).searchParams.get("orderId");
    if (raw !== null) {
      const orderId = z.uuid().safeParse(raw);
      if (!orderId.success) throw new HttpError(400, "Neispravna porudžbina.");
      if (!calculusTransferReady()) throw new HttpError(503, "Veza sa Calculusom nije dostupna.");
      await rateLimit(request, "calculus-document-inspection", 40, actor.id);
      return Response.json(await inspectCalculusOrder(orderId.data, loadCalculusDraftConfig(), false), noStore);
    }
    return Response.json(await overview(), noStore);
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const actor = await requireAdmin(request);
    const { automaticEnabled } = await parseBody(request, settingsSchema, 256);
    if (automaticEnabled && !calculusTransferReady())
      throw new HttpError(409, "Automatsko slanje je dostupno nakon podešavanja veze sa Calculusom.");
    await rateLimit(request, "calculus-transfer-settings", 25, actor.id);
    const { error } = await getAdminClient(AbortSignal.timeout(5000)).rpc("set_calculus_automatic_transfer", {
      p_actor_id: actor.id, p_enabled: automaticEnabled,
    });
    if (error) throw new HttpError(503, unavailable);
    if (automaticEnabled) {
      after(() => processCalculusQueue(1).catch(() => {
        console.error("Pokretanje Calculus reda nije uspelo. Red ostaje sačuvan.");
      }));
    }
    return Response.json(await overview(), noStore);
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    if (!calculusTransferReady()) throw new HttpError(503, "Prenos u Calculus još nije uključen.");
    const { orderId, action } = await parseBody(request, orderSchema, 256);
    if (action === "inspect") {
      await rateLimit(request, "calculus-document-inspection", 40, actor.id);
      const result = await inspectCalculusOrder(orderId, loadCalculusDraftConfig());
      await recordInspectedFiscalEvidence(orderId, result);
      return Response.json(result, noStore);
    }
    await rateLimit(request, "calculus-draft-export", 20, actor.id);
    if (action === "remove") {
      const result = await removeCalculusDocument(orderId, actor.id, "manual");
      return Response.json({ ...result, state: null }, noStore);
    }
    return Response.json(await transferCalculusOrder(orderId, actor.id), noStore);
  } catch (error) {
    return apiError(error);
  }
}
