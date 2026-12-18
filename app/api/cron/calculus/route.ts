import { timingSafeEqual } from "node:crypto";
import { calculusTransferReady, processCalculusQueue, removeCancelledCalculusDocuments } from "@/lib/server/calculus-transfer";
import { apiError } from "@/lib/server/http";
import { HttpError } from "@/lib/server/supabase";
import { processFiscalChecks } from "@/lib/server/fiscal-tracking";

export const runtime = "nodejs";
export const maxDuration = 180;

export async function GET(request: Request) {
  try {
    const secret = process.env.CRON_SECRET;
    const expected = Buffer.from(`Bearer ${secret ?? ""}`);
    const given = Buffer.from(request.headers.get("authorization") ?? "");
    if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected))
      throw new HttpError(401, "Pristup nije dozvoljen.");
    const startedAt = Date.now();
    const enabled = calculusTransferReady();
    const fiscal = enabled ? await processFiscalChecks(3, startedAt + 22_000).catch(() => ({ checked: 0, observed: 0 })) : { checked: 0, observed: 0 };
    // Bound recovery work by the function deadline. Alternate cancellation priority
    // so an unusually slow FA queue cannot indefinitely postpone cancellation review.
    const deadline = startedAt + 175_000;
    const cancellationsFirst = Math.floor(startedAt / 300_000) % 2 === 0;
    let removed = 0;
    if (enabled && cancellationsFirst)
      removed = await removeCancelledCalculusDocuments(1).catch(() => 0);
    const processed = enabled ? await processCalculusQueue(3, deadline) : 0;
    if (enabled && !cancellationsFirst && deadline - Date.now() >= 60_000)
      removed = await removeCancelledCalculusDocuments(1).catch(() => 0);
    return Response.json({ processed, removed, fiscal }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return apiError(error);
  }
}
