import { apiError } from "@/lib/server/http";
import { assertPaymentOrderOpen, ownedPaymentAttempt, paymentFormResponse, paymentHeaders } from "@/lib/server/payments";
import { publicPaymentOrigin } from "@/lib/server/payment-config";
import { getAdminClient, HttpError } from "@/lib/server/supabase";
export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const row = await ownedPaymentAttempt(request, (await context.params).id);
    const backToStatus = () => new Response(null, { status: 303, headers: {
      ...paymentHeaders, Location: publicPaymentOrigin() + "/placanje/" + row.id,
    } });
    if (row.kind === "bank_transfer") throw new HttpError(409, "Ova porudžbina koristi QR nalog za uplatu.");
    if (row.gateway_opened_at || row.status !== "pending") return backToStatus();
    const receipt = await assertPaymentOrderOpen(row);
    const response = paymentFormResponse(row, receipt);
    // Generate first. Only one concurrent request can then deliver this signed form.
    const { data, error } = await getAdminClient(AbortSignal.timeout(5000))
      .rpc("open_card_gateway_once", { p_attempt_id: row.id, p_nonce: row.nonce });
    if (error) throw new HttpError(503, "Prelazak na banku nije potvrđen. Proverite status plaćanja.");
    return data === true ? response : backToStatus();
  }
  catch (error) { return apiError(error); }
}
