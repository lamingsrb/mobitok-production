import { after } from "next/server";
import { z } from "zod";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { calculusTransferReady, removeCancelledCalculusDocuments } from "@/lib/server/calculus-transfer";
import { ORDER_REFERENCE, orderManagementError, sendOrderCancellation } from "@/lib/server/order-management";
import { getAdminClient, getRequestUser, HttpError } from "@/lib/server/supabase";

export const runtime = "nodejs";

const input = z.object({
  reference: z.string().regex(ORDER_REFERENCE, "Proveri broj porudžbine."),
  token: z.string().regex(/^[a-f0-9]{64}$/, "Veza za otkazivanje nije važeća.").optional(),
}).strict();

export async function POST(request: Request) {
  try {
    const body = await parseBody(request, input, 1024);
    const user = body.token ? null : await getRequestUser(request);
    await rateLimit(request, "cancel-order", 10, user?.id);
    const { data, error } = await getAdminClient(AbortSignal.timeout(8000)).rpc("customer_cancel_order", {
      p_reference: body.reference,
      p_user_id: user?.id ?? null,
      p_guest_token: body.token ?? null,
    });
    if (error) return orderManagementError(error.message, true);
    if (data?.status !== "cancelled") throw new HttpError(503, "Proveri status porudžbine pre novog pokušaja.");
    if (data.changed && !data.demo && typeof data.id === "string") {
      after(() => sendOrderCancellation(data.id, body.reference));
      // Nezavršen nacrt otkazane porudžbine se briše iz Calculusa; cron je rezervni prolaz.
      if (calculusTransferReady()) after(() => removeCancelledCalculusDocuments(2).then(() => undefined, () => {
        console.error("Brisanje nacrta otkazane porudžbine iz Calculusa nije uspelo. Pokušaće se ponovo.");
      }));
    }
    return Response.json({ status: "cancelled", changed: data.changed === true }, {
      headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  } catch (error) {
    return apiError(error);
  }
}
