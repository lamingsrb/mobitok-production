import { z } from "zod";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { getAdminClient, HttpError, requireAdmin } from "@/lib/server/supabase";
import { paymentHeaders, type PaymentAttemptRow } from "@/lib/server/payments";
import { inquireRaiffeisenAuthorization } from "@/lib/server/raiffeisen-inquiry";

export const runtime = "nodejs";
const inquiry = z.object({ orderId: z.uuid() }).strict();

// Read-only bank evidence. Staff cannot supply the amount, merchant, bank ID or result.
export async function POST(request: Request) {
  try {
    const user = await requireAdmin(request);
    const { orderId } = await parseBody(request, inquiry, 512);
    await rateLimit(request, "card-inquiry", 60, user.id);
    const { data, error } = await getAdminClient(AbortSignal.timeout(5000))
      .from("payment_attempts").select("*").eq("order_id", orderId)
      .eq("environment", "production").eq("test_mode", false).maybeSingle();
    if (error || !data) throw new HttpError(409, "Proveri ID naloga na portalu banke.");
    const result = await inquireRaiffeisenAuthorization(data as PaymentAttemptRow);
    if (!result) throw new HttpError(409, "Nije moguće pouzdano potvrditi rezervaciju. Proveri istoriju na portalu banke pre dalje obrade.");
    return Response.json({ orderId, authorizedAt: result.authorizedAt, amountMinor: Number(data.amount_minor), currency: "RSD" },
      { headers: paymentHeaders });
  } catch (error) { return apiError(error); }
}
