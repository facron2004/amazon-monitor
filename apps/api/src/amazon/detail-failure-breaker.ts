import { intEnv } from "./config.js";

/**
 * How many *consecutive* product-detail page failures to tolerate before the
 * collector gives up on detail enrichment for the rest of the job.
 *
 * Detail pages are the expensive half of a collection job: one keyword page can
 * ask for 48 of them (three pages after lazy-load scrolling = up to 144), each
 * with its own navigation and settle window. When Amazon starts throttling, every
 * one of those attempts burns its full timeout and the job reaches the worker's
 * wall-clock deadline having collected nothing extra — while also looking more
 * and more like a scraper. Tripping after a handful of consecutive failures keeps
 * the already-parsed list data and stops the hammering.
 *
 * 0 disables the breaker.
 */
export function detailFailureLimit(): number {
  return intEnv("AMAZON_COLLECT_DETAIL_FAILURE_LIMIT", 5, 0, 100);
}

export type DetailFailureKind = "blocked" | "throttled" | "transient" | "not_found";

/**
 * Consecutive-failure breaker for detail-page collection. A single success resets
 * the streak, so an occasional deleted/unavailable product never trips it.
 */
export class DetailFailureBreaker {
  private consecutiveFailures = 0;
  private tripped = false;

  constructor(private readonly limit: number = detailFailureLimit()) {}

  get isTripped(): boolean {
    return this.tripped;
  }

  get failures(): number {
    return this.consecutiveFailures;
  }

  get threshold(): number {
    return this.limit;
  }

  /**
   * Records a failed detail read; returns true when this failure trips the breaker.
   *
   * - `"blocked"`: trips immediately (1 occurrence) so detail workers stop hammering.
   * - `"throttled"`: weighs 2 toward the consecutive failure limit.
   * - `"transient"`: weighs 1 (default).
   * - `"not_found"`: missing/deleted ASINs do not advance or poison the streak.
   */
  recordFailure(kind: DetailFailureKind = "transient"): boolean {
    if (this.limit <= 0 || this.tripped) {
      return false;
    }
    if (kind === "not_found") {
      return false;
    }
    if (kind === "blocked") {
      this.consecutiveFailures = Math.max(this.consecutiveFailures + 1, this.limit);
      this.tripped = true;
      return true;
    }
    this.consecutiveFailures += kind === "throttled" ? 2 : 1;
    if (this.consecutiveFailures >= this.limit) {
      this.tripped = true;
      return true;
    }
    return false;
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
  }
}
