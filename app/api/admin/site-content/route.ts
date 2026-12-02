import { saveSiteContentSchema } from "@/lib/site-content-schema";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { publishAdminSiteContent, readAdminSiteContent } from "@/lib/server/site-content";
import { requireAdmin } from "@/lib/server/supabase";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const actor = await requireAdmin(request);
    await rateLimit(request, "site-content-read", 120, actor.id);
    return await readAdminSiteContent(actor.id, request.signal);
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const actor = await requireAdmin(request);
    await rateLimit(request, "site-content-write", 40, actor.id);
    const { content, revision } = await parseBody(request, saveSiteContentSchema, 96_000);
    return await publishAdminSiteContent(actor.id, revision, { content }, request.signal);
  } catch (error) {
    return apiError(error);
  }
}
