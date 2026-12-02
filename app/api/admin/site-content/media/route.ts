import { apiError, rateLimit } from "@/lib/server/http";
import { uploadSiteImage } from "@/lib/server/site-content-media";
import { requireAdmin } from "@/lib/server/supabase";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    await rateLimit(request, "site-content-media", 45, actor.id);
    const result = await uploadSiteImage(actor.id, request);
    return Response.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
