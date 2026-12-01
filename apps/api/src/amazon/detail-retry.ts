import type { DetailRetryState } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { detailRetryCooldownHours, detailRetryFailureThreshold } from "./config.js";

/**
 * Hooks the detail collector uses to remember failing product pages.
 *
 * Kept as a small interface so the collector stays store-free (and testable): the
 * pipeline supplies the store-backed implementation, tests supply spies.
 */
export interface DetailRetryHooks {
  /** Skip reason when the ASIN is cooling down after repeated failures. */
  shouldSkip(asin: string, marketplace: string): string | null;
  recordFailure(asin: string, marketplace: string, error: string): void;
  recordSuccess(asin: string, marketplace: string): void;
}

/** Pure decision: is the stored state still inside its retry cooldown? */
export function detailRetrySkipReason(state: DetailRetryState | null, now = Date.now()): string | null {
  if (!state?.nextRetryAt) return null;
  const until = new Date(state.nextRetryAt).getTime();
  if (!Number.isFinite(until) || until <= now) return null;
  return `detail page cooling down until ${state.nextRetryAt} after ${state.consecutiveFailures} failure(s)`;
}

/** Next retry timestamp once the failure streak reaches the threshold. */
export function nextDetailRetryAt(failures: number, now = Date.now()): string | null {
  if (failures < detailRetryFailureThreshold()) return null;
  return new Date(now + detailRetryCooldownHours() * 3_600_000).toISOString();
}

/**
 * Store-backed hooks. Every store call is guarded: the retry memory is an
 * optimisation and must never break the actual collection.
 */
export function createDetailRetryHooks(
  store: Store,
  options: { orgId: number; forceRefresh?: boolean }
): DetailRetryHooks {
  const { orgId } = options;
  const forceRefresh = options.forceRefresh === true;
  return {
    shouldSkip(asin, marketplace) {
      if (forceRefresh) return null;
      try {
        return detailRetrySkipReason(store.getDetailRetryState(orgId, marketplace, asin));
      } catch {
        return null;
      }
    },
    recordFailure(asin, marketplace, error) {
      try {
        const previous = store.getDetailRetryState(orgId, marketplace, asin);
        const failures = (previous?.consecutiveFailures ?? 0) + 1;
        store.recordDetailFailure({ orgId, marketplace, asin, error, nextRetryAt: nextDetailRetryAt(failures) });
      } catch {
        // Ignore: retry memory is best-effort.
      }
    },
    recordSuccess(asin, marketplace) {
      try {
        // Keep the row (and its recovery counter) when the page had failed before;
        // only a first-time success has nothing to update.
        if (store.getDetailRetryState(orgId, marketplace, asin)) {
          store.markDetailRetryRecovered(orgId, marketplace, asin);
        }
      } catch {
        // Ignore.
      }
    }
  };
}
