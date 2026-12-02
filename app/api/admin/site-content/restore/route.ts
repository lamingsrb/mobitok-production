import { restoreSiteContentSchema } from "@/lib/site-content-schema";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { publishAdminSiteContent } from "@/lib/server/site-content";
import { requireAdmin } from "@/lib/server/supabase";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const actor = await requireAdmin(request);
    await rateLimit(request, "site-content-write", 40, actor.id);
    const { revision, targetRevision } = await parseBody(request, restoreSiteContentSchema, 512);
    return await publishAdminSiteContent(actor.id, revision, { targetRevision }, request.signal);
  } catch (error) {
    return apiError(error);
  }
}
