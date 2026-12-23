import { z } from "zod";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { requireAdmin, HttpError } from "@/lib/server/supabase";
import { verifyFiscalAttachment } from "@/lib/server/fiscal-mail";

export const runtime = "nodejs";
export const maxDuration = 80;
const noStore = { headers: { "Cache-Control": "no-store" } };
const maxBody = 2_800_000;
const receipt = z.strictObject({
  orderId: z.uuid(),
  documentId: z.string().regex(/^[1-9]\d{0,9}$/),
  fiscalNumber: z.string().regex(/^[A-Z0-9]{8}-[A-Z0-9]{8}-[1-9]\d{0,9}$/),
  pdfBase64: z.string().min(8).max(2_796_204),
});

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    await rateLimit(request, "fiscal-mail-verify", 30, actor.id);
    if (Number(request.headers.get("content-length")) > maxBody)
      throw new HttpError(413, "PDF računa ne može biti veći od 2 MB.");
    const input = await parseBody(request, receipt, maxBody);
    return Response.json(await verifyFiscalAttachment(actor.id, input), noStore);
  } catch (error) {
    return apiError(error);
  }
}
