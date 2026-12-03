import { intEnv } from "./config.js";
import { throwIfAborted, type AbortableCollectOptions } from "./abort.js";

/**
 * Time budget for a single collect job.
 *
 * The worker kills a job at its wall-clock deadline (`AMAZON_WORKER_JOB_TIMEOUT_MS`,
 * 10 minutes by default). A hard kill throws away everything the crawler had
 * already gathered — including the write phase, so a job that spent nine
 * minutes scraping could still store zero rows.
 *
 * The deadline below is therefore *soft*: the collector stops starting new
 * crawl work shortly before the hard deadline and returns the pages it already
 * has, leaving the remaining budget for the pipeline's normalise + write phase.
 * Callers that have no deadline (CLI collection) run unchanged.
 */
const DEFAULT_RESERVE_RATIO = 0.12;
const MIN_RESERVE_MS = 15_000;
const MAX_RESERVE_MS = 120_000;

/** Typical cost of one SERP / Best Sellers list page, used to decide whether to start one. */
export const LIST_PAGE_BUDGET_MS = 30_000;
/** Typical cost of one product detail page, used to decide whether to start one. */
export const DETAIL_PAGE_BUDGET_MS = 6_000;
/** Cost of one lazy-load scroll pass on a Best Sellers page. */
export const SCROLL_PASS_BUDGET_MS = 2_000;

/**
 * How much of the job budget to leave for the write phase. Sized from the job
 * timeout, because a longer crawl also means more rows to store.
 */
export function collectionSaveReserveMs(jobTimeoutMs: number): number {
  const override = intEnv("AMAZON_COLLECT_SAVE_RESERVE_MS", -1, -1, 30 * 60_000);
  if (override >= 0) {
    return override;
  }
  if (jobTimeoutMs <= 0) {
    return 0;
  }
  return Math.min(MAX_RESERVE_MS, Math.max(MIN_RESERVE_MS, Math.floor(jobTimeoutMs * DEFAULT_RESERVE_RATIO)));
}

/**
 * Epoch ms after which the collector must stop starting new work.
 * `undefined` means "no budget" — the historical, unbounded behaviour.
 */
export function collectionDeadlineAt(startedAt: number, jobTimeoutMs: number): number | undefined {
  if (!Number.isFinite(jobTimeoutMs) || jobTimeoutMs <= 0) {
    return undefined;
  }
  return startedAt + Math.max(0, jobTimeoutMs - collectionSaveReserveMs(jobTimeoutMs));
}

/**
 * Whether there is still room to start another unit of crawl work.
 *
 * `estimatedWorkMs` is a coarse cost estimate for the unit about to start, so a
 * detail page is not launched with three seconds of budget left.
 */
export function hasCollectionBudget(deadlineAt: number | undefined, estimatedWorkMs = 0): boolean {
  if (deadlineAt === undefined) {
    return true;
  }
  return Date.now() + Math.max(0, estimatedWorkMs) < deadlineAt;
}

export function canStartFirstListPage(options: AbortableCollectOptions, label: string): boolean {
  throwIfAborted(options.signal);
  if (hasCollectionBudget(options.deadlineAt, LIST_PAGE_BUDGET_MS)) return true;
  console.warn(`[Collector] ${label} stopped before the first page: job time budget exhausted.`);
  options.onPhaseStats?.({ pageCount: 0, cardCount: 0, detailCount: 0, listMs: 0, detailMs: 0 });
  return false;
}

/** Floor for a clamped navigation timeout, so a page is never given zero chance. */
const MIN_EFFECTIVE_TIMEOUT_MS = 2_000;

/**
 * Clamp a configured navigation timeout to the remaining job budget.
 *
 * The soft deadline only stops *new* units from starting; one already running
 * page navigation could still wait the full configured timeout (90s in the
 * shipped .env) and push a job past the worker's hard kill — which loses the
 * whole run. Clamping keeps the overrun inside the reserved write window.
 */
export function boundedTimeoutMs(deadlineAt: number | undefined, configuredMs: number): number {
  if (deadlineAt === undefined || !Number.isFinite(deadlineAt)) {
    return configuredMs;
  }
  const remaining = deadlineAt - Date.now();
  return Math.max(MIN_EFFECTIVE_TIMEOUT_MS, Math.min(configuredMs, remaining));
}
