import { timingSafeEqual } from "node:crypto";
import { processCalculusArticles } from "@/lib/server/calculus-article-import";
import { calculusTransferReady } from "@/lib/server/calculus-transfer";
import { apiError } from "@/lib/server/http";
import { HttpError } from "@/lib/server/supabase";

export const runtime = "nodejs";
export const maxDuration = 300;

// Early morning, in short runs after the catalog refresh; the backlog continues in the next run.
export async function GET(request: Request) {
  try {
    const secret = process.env.CRON_SECRET;
    const expected = Buffer.from(`Bearer ${secret ?? ""}`);
    const given = Buffer.from(request.headers.get("authorization") ?? "");
    if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected))
      throw new HttpError(401, "Pristup nije dozvoljen.");
    if (!calculusTransferReady()) return Response.json({ enabled: false }, { headers: { "Cache-Control": "no-store" } });
    const result = await processCalculusArticles(Date.now() + 270_000);
    console.info("Calculus articles", JSON.stringify(result));
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
