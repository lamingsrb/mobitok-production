import { inboxChange, inboxSettings } from "@/lib/server/fiscal-inbox";
import { apiError, parseBody, rateLimit } from "@/lib/server/http";
import { requireAdmin } from "@/lib/server/supabase";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  try {
    const user = await requireAdmin(request);
    await rateLimit(request, "fiscal-inbox-settings", 350, user.id);
    return Response.json(await inboxSettings(user.id), { headers });
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  try {
    const user = await requireAdmin(request);
    await rateLimit(request, "fiscal-inbox-change", 20, user.id);
    const change = await parseBody(request, inboxChange, 512);
    return Response.json(await inboxSettings(user.id, change), { headers });
  } catch (error) { return apiError(error); }
}
