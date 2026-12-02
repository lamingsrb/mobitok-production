import { apiError } from "@/lib/server/http";
import { authorizedSiteMediaCleanup, cleanSiteMedia } from "@/lib/server/site-content-media";
import { HttpError } from "@/lib/server/supabase";

export const runtime = "nodejs";
export const maxDuration = 40;

export async function POST(request: Request) {
  try {
    if (!authorizedSiteMediaCleanup(request.headers.get("authorization"))) throw new HttpError(401, "Pristup nije dozvoljen.");
    return Response.json(await cleanSiteMedia(request.signal), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
