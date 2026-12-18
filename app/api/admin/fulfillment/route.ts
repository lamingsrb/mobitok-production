import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { requireAdmin } from "@/lib/server/supabase";
import { executeFulfillmentAction, fulfillmentActionSchema, fulfillmentCodDueOverview, fulfillmentProcurementOverview } from "@/lib/server/fulfillment";

export const runtime = "nodejs";
export const maxDuration = 60;
const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: Request) {
  try {
    const actor = await requireAdmin(request);
    await rateLimit(request, "fulfillment-read", 120, actor.id);
    if (new URL(request.url).searchParams.get("view") === "cod_due") {
      return Response.json(await fulfillmentCodDueOverview(actor.id), noStore);
    }
    return Response.json(await fulfillmentProcurementOverview(actor.id), noStore);
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    await rateLimit(request, "fulfillment-write", 80, actor.id);
    const action = await parseBody(request, fulfillmentActionSchema, 180_000);
    return Response.json(await executeFulfillmentAction(actor.id, action), noStore);
  } catch (error) {
    return apiError(error);
  }
}
