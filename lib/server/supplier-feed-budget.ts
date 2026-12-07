// Background BTM and 3G downloads get more upstream time without consuming the commit reserve.
export const BACKGROUND_FEED_TIMEOUT_MS = 90_000;
export const BACKGROUND_FEED_COMMIT_RESERVE_MS = 60_000;
const MIN_BACKGROUND_FEED_TIMEOUT_MS = 45_000;

export class SupplierFeedBudgetError extends Error {
  readonly code = "FEED_BUDGET_TOO_SMALL";
  constructor(supplier: "btm" | "trig") {
    const label = supplier === "btm" ? "BTM" : "3G";
    super(`Nema dovoljno vremena za bezbedno osve\u017eavanje ${label} izvora. Prethodni katalog je sa\u010duvan.`);
    this.name = "SupplierFeedBudgetError";
  }
}

/** Undefined preserves the default timeout for suppliers outside the extended background path. */
export function backgroundFeedTimeoutMs(supplier: string, deadline: number, now = Date.now()): number | undefined {
  if (supplier !== "btm" && supplier !== "trig") return undefined;
  const timeout = Math.min(BACKGROUND_FEED_TIMEOUT_MS, Math.floor(deadline - now - BACKGROUND_FEED_COMMIT_RESERVE_MS));
  if (!Number.isFinite(deadline) || !Number.isFinite(now) || timeout < MIN_BACKGROUND_FEED_TIMEOUT_MS)
    throw new SupplierFeedBudgetError(supplier);
  return timeout;
}
