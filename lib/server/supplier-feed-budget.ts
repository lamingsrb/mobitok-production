// Apply the same staging reserve to every background adapter.
export const BACKGROUND_FEED_TIMEOUT_MS = 90_000;
export const BACKGROUND_FEED_COMMIT_RESERVE_MS = 60_000;
const MIN_BACKGROUND_FEED_TIMEOUT_MS = 45_000;

export class SupplierFeedBudgetError extends Error {
  readonly code = "FEED_BUDGET_TOO_SMALL";
  constructor(supplier: string) {
    const label = new Map([["btm", "BTM"], ["trig", "3G"], ["dv", "Digital Vision"], ["msmobile", "MS Mobile"]]).get(supplier);
    super(`Nema dovoljno vremena za bezbedno osve\u017eavanje ${label ? label + " " : ""}izvora. Prethodni katalog je sa\u010duvan.`);
    this.name = "SupplierFeedBudgetError";
  }
}

/** Clip each request to one shared deadline without taking time from staging. */
export function feedRequestTimeoutMs(supplier: string, deadline: number | undefined, max: number, now = Date.now()): number {
  if (deadline === undefined) return max;
  const timeLeft = Math.floor(deadline - now - BACKGROUND_FEED_COMMIT_RESERVE_MS);
  if (!Number.isFinite(deadline) || !Number.isFinite(now) || timeLeft <= 0)
    throw new SupplierFeedBudgetError(supplier);
  return Math.min(max, timeLeft);
}

/** Start or repeat a feed only when there is a reasonable window to download it. */
export function backgroundFeedTimeoutMs(supplier: string, deadline: number, now = Date.now()): number {
  const timeout = feedRequestTimeoutMs(supplier, deadline, BACKGROUND_FEED_TIMEOUT_MS, now);
  if (timeout < MIN_BACKGROUND_FEED_TIMEOUT_MS) throw new SupplierFeedBudgetError(supplier);
  return timeout;
}
