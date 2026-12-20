import { timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { processFiscalInbox } from "@/lib/server/fiscal-inbox";
import { calculusTransferReady, processCalculusQueue, removeCancelledCalculusDocuments } from "@/lib/server/calculus-transfer";
import { apiError } from "@/lib/server/http";
import { HttpError } from "@/lib/server/supabase";
import { processFiscalChecks } from "@/lib/server/fiscal-tracking";
import { processOtpObservations } from "@/lib/server/otp-observation";
import { processFiscalMailDelivery } from "@/lib/server/fiscal-mail";
import { processCalculusFulfillmentJobs } from "@/lib/server/calculus-fulfillment-writes";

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
    const otpChecks = enabled ? await processOtpObservations(2, Math.min(startedAt + 37_000, Date.now() + 15_000)).catch(() => 0) : 0;
    const mailChecks = await processFiscalMailDelivery(Date.now() + 9000).catch(() => 0);
    // Bound recovery work by the function deadline. Alternate cancellation priority
    // so an unusually slow FA queue cannot indefinitely postpone cancellation review.
    const deadline = startedAt + 175_000;
    const slot = Math.floor(startedAt / 300_000) % 4;
    const cancellationsFirst = slot === 0 || slot === 1;
    let fulfillmentTransfers = 0;
    // The disabled DB flags make these calls return before any Calculus request.
    // Dedicated slots preserve opportunities for existing FA and cancellation jobs.
    if (enabled && (slot === 0 || slot === 2)) {
      fulfillmentTransfers = await processCalculusFulfillmentJobs(slot === 0 ? "ukm" : "otp", 1, undefined, deadline - 10_000).catch(() => 0);
    }
    let removed = 0;
    if (enabled && cancellationsFirst && deadline - Date.now() >= 60_000)
      removed = await removeCancelledCalculusDocuments(1).catch(() => 0);
    const processed = enabled ? await processCalculusQueue(3, deadline) : 0;
    if (enabled && !cancellationsFirst && deadline - Date.now() >= 60_000)
      removed = await removeCancelledCalculusDocuments(1).catch(() => 0);
    if (deadline - Date.now() > 65_000) after(async () => {
      // Catch up after delayed fiscalization, lost connections or a terminated upload worker.
      for (let i = 0; i < 3 && deadline - Date.now() > 65_000; i++) {
        if (!await processFiscalInbox().catch(() => false)) break;
      }
    });
    return Response.json({ processed, removed, fiscal, otpChecks, mailChecks, fulfillmentTransfers }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return apiError(error);
  }
}
