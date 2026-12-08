import { isoDate, type CollectTaskLog, type CollectedReview, type ProductReviewSyncState } from "@amazon-monitor/shared";
import { abortErrorIfSignaled, throwIfAborted } from "./amazon/abort.js";
import { runLimitedConcurrency } from "./amazon/concurrency.js";
import {
  proxyCooldownMs,
  reviewBlockedCooldownMs,
  reviewBreakerPauseMs,
  reviewBreakerThreshold,
  reviewCollectionConcurrency,
  reviewSyncTtlHours
} from "./amazon/config.js";
import { formatDuration, ts } from "./log.js";
import {
  dedupeCollectedReviews,
  PlaywrightAmazonReviewCollector,
  type AmazonReviewCollector,
  type ReviewCollectTarget
} from "./amazon/review-collector.js";
import { ProxyPool } from "./amazon/proxy-pool.js";
import { classifyCollectionError, isAmazonReviewBlockError } from "./amazon/retry.js";
import type { CollectionBreakerState } from "./collect-breaker.js";
import type { Store } from "./store.js";
import { insertTaskLogWithTelemetry } from "./store/operational-store.js";
import type { CollectJobResult } from "./worker-types.js";

export interface ReviewVocCollectionOptions {
  collector?: AmazonReviewCollector;
  signal?: AbortSignal;
  forceRefresh?: boolean;
  /** Explicitly bypass active cooldown/breaker windows (manual CLI override only). */
  ignoreCooldown?: boolean;
  ensureActive?: () => void;
  organizationId?: number;
}

const REVIEW_DATA_SOURCE = "amazon_playwright";
const REVIEW_TASK_LOG_TYPE = "review_voc_collect";

const defaultReviewCollector = new PlaywrightAmazonReviewCollector();

// ── Process-wide circuit breaker (风控) ─────────────────────────────────────
// After N consecutive blocked review jobs, all review collection in this
// process fails fast for a pause window instead of hammering Amazon.
let consecutiveBlockedReviews = 0;
let reviewCollectionPausedUntil = 0;

/**
 * Review collection is process-wide rate-sensitive: the own-product pipeline and
 * the competitor pipeline share the same breaker so a blocked burst on one surface
 * pauses the other too.
 */
export function reviewCollectionPausedForMs(): number {
  return Math.max(0, reviewCollectionPausedUntil - Date.now());
}

export function recordReviewCollectionBlocked(): number {
  consecutiveBlockedReviews += 1;
  if (consecutiveBlockedReviews >= reviewBreakerThreshold()) {
    reviewCollectionPausedUntil = Date.now() + reviewBreakerPauseMs();
  }
  return reviewBlockedCooldownMs();
}

export function recordReviewCollectionSucceeded(): void {
  consecutiveBlockedReviews = 0;
}

/** Test hook: reset the process-wide breaker state. */
export function resetReviewCollectionCircuitBreaker(): void {
  consecutiveBlockedReviews = 0;
  reviewCollectionPausedUntil = 0;
}

/** Snapshot of the process-wide review collection breaker when active or tripped. */
export function getReviewCollectionBreakerState(now = Date.now()): CollectionBreakerState | null {
  const pausedForMs = Math.max(0, reviewCollectionPausedUntil - now);
  if (consecutiveBlockedReviews <= 0 && pausedForMs <= 0) return null;
  return {
    taskType: REVIEW_TASK_LOG_TYPE,
    marketplace: "global",
    consecutiveBlocks: consecutiveBlockedReviews,
    pausedUntil: pausedForMs > 0 ? new Date(reviewCollectionPausedUntil).toISOString() : null,
    pausedForMs
  };
}

/** A terminal, operator-actionable failure — never retried by the queue. */
class ReviewVocTerminalError extends Error {
  public override readonly name = "ReviewVocTerminalError";
}

/** A cooldown failure — the queue may retry this after retryAfterMs. */
class ReviewVocCooldownError extends Error {
  public constructor(
    message: string,
    public readonly retryAfterMs: number
  ) {
    super(message);
  }
}

function reviewSyncTtlMs(): number {
  return reviewSyncTtlHours() * 3_600_000;
}

function syncStateFresh(syncState: ProductReviewSyncState | null): boolean {
  if (!syncState?.lastSuccessAt) return false;
  const ageMs = Date.now() - new Date(syncState.lastSuccessAt).getTime();
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs < reviewSyncTtlMs();
}

function syncStateBlockedForMs(syncState: ProductReviewSyncState | null): number {
  if (!syncState?.blockedUntil) return -1;
  return new Date(syncState.blockedUntil).getTime() - Date.now();
}

export async function runReviewVocCollectionForAll(
  store: Store,
  date = isoDate(),
  options: ReviewVocCollectionOptions = {}
): Promise<CollectTaskLog[]> {
  const products = store.listReviewCollectionTargets(options.organizationId);
  return runLimitedConcurrency(products, reviewCollectionConcurrency(), (product) =>
    runReviewVocCollectionForProduct(store, product.id, date, options));
}

export async function runReviewVocCollectionForProduct(
  store: Store,
  productId: number,
  date = isoDate(),
  options: ReviewVocCollectionOptions = {}
): Promise<CollectJobResult> {
  const startTime = new Date().toISOString();
  const t0 = Date.now();
  const ensureActive = () => {
    throwIfAborted(options.signal);
    options.ensureActive?.();
  };

  let productExisted = false;
  let productSku = String(productId);
  let productMarketplace: string | null = null;

  try {
    ensureActive();
    const product = store.getProduct(productId);
    productExisted = Boolean(product);
    if (!product || (options.organizationId !== undefined && product.orgId !== options.organizationId)) {
      throw new ReviewVocTerminalError(`Review VOC product ${productId} not found`);
    }
    productSku = product.sku;
    productMarketplace = product.marketplace;
    if (!product.asin) {
      throw new ReviewVocTerminalError(`Product ${product.sku} has no ASIN; review collection is impossible`);
    }

    // ── Circuit breaker: fail fast while the pause window is active.
    ensureActive();
    const pausedForMs = reviewCollectionPausedUntil - Date.now();
    if (pausedForMs > 0 && options.ignoreCooldown !== true) {
      throw new ReviewVocCooldownError(
        `Review collection is paused after repeated blocks; retry in ${formatDuration(pausedForMs)}`,
        pausedForMs
      );
    }

    // ── Freshness skip: within TTL the job completes without a page visit
    // and without a task log. A success log here is noise — nothing was
    // collected — and a failed log would make the queue retry a fresh product.
    // Force refresh bypasses freshness TTL, never an active cooldown/breaker.
    const syncState = store.getProductReviewSyncState(productId, options.organizationId);
    if (options.forceRefresh !== true && syncStateFresh(syncState)) {
      const skipped = `synced ${formatHoursAgo(syncState?.lastSuccessAt ?? "")} ago, within TTL`;
      console.log(`[${ts()}] [ReviewVoc] - sku=${productSku} skipped: ${skipped}`);
      return skippedReviewResult(product.orgId, productSku, productMarketplace, startTime, skipped);
    }
    const blockedForMs = syncStateBlockedForMs(syncState);
    if (blockedForMs > 0 && options.ignoreCooldown !== true) {
      throw new ReviewVocCooldownError(
        `Review collection for ${productSku} is cooling down after a block; retry in ${formatDuration(blockedForMs)}`,
        blockedForMs
      );
    }

    ensureActive();
    console.log(
      `[${ts()}] [ReviewVoc] Collecting reviews for sku=${productSku} asin=${product.asin} marketplace=${product.marketplace}...`
    );
    store.upsertProductReviewSyncState({ productId, lastAttemptAt: new Date().toISOString() });

    const collector = options.collector ?? defaultReviewCollector;
    const target: ReviewCollectTarget = {
      productId: product.id,
      asin: product.asin,
      marketplace: product.marketplace
    };
    const pages = await collector.collect(target, date, {
      signal: options.signal,
      forceRefresh: options.forceRefresh
    });
  const criticalPages = pages.filter((page) => page.filterByStar === "critical");
  const criticalPageCount = criticalPages.length;
  const criticalReviewCount = criticalPages.reduce((sum, page) => sum + page.reviews.length, 0);
  const helpfulPages = pages.filter((page) => page.sortBy === "helpful");
  const helpfulPageCount = helpfulPages.length;
  const helpfulReviewCount = helpfulPages.reduce((sum, page) => sum + page.reviews.length, 0);
  const topStarPages = pages.filter((page) => page.filterByStar === "five_star");
  const topStarPageCount = topStarPages.length;
  const topStarReviewCount = topStarPages.reduce((sum, page) => sum + page.reviews.length, 0);
    ensureActive();

    // The critical pass may repeat reviews already present in the recent list.
  const collectedReviews = dedupeCollectedReviews(pages.flatMap((page) => page.reviews));
    const usableReviews = collectedReviews.filter(
      (review): review is CollectedReview & { reviewDate: string } => review.reviewDate !== null
    );
    const skippedDateCount = collectedReviews.length - usableReviews.length;
    const zeroReviewPage = pages.some((page) => page.zeroReviewPage);
    const syncedAt = new Date().toISOString();
    const nextDueAt = new Date(Date.now() + reviewSyncTtlMs()).toISOString();
    // We visited a page, were not blocked, but stored nothing while the page
    // did show review cards — that is a parse-quality gap, not a success.
    // The queue only retries a failed task log, so partial must be failed and
    // retryable; otherwise the gap is recorded as a completed job.
    const syncStatus = !zeroReviewPage && usableReviews.length === 0 && pages.length > 0 ? "partial" : "success";

    store.runInTransaction(() => {
      store.upsertProductReviews(usableReviews.map((review) => ({
        productId: product.id,
        reviewDate: review.reviewDate,
        externalReviewId: review.externalReviewId,
        rating: review.rating,
        title: review.title,
        body: review.body,
        reviewerName: review.reviewerName,
        variant: review.variant,
        verifiedPurchase: review.verifiedPurchase,
        helpfulVotes: review.helpfulVotes,
        dataSource: REVIEW_DATA_SOURCE,
        lastSyncedAt: syncedAt,
        syncStatus: "success",
        syncError: null
      })));
      store.upsertProductReviewSyncState({
        productId,
        lastAttemptAt: syncedAt,
        lastSuccessAt: syncStatus === "success" ? syncedAt : null,
        nextDueAt: syncStatus === "success" ? nextDueAt : null,
        reviewCount: store.countProductReviews(productId),
        syncStatus,
        syncError: syncStatus === "partial" ? "No storable reviews extracted from a page that showed review cards" : null,
        blockedCount: 0,
        blockedUntil: null
      });
    }, () => ensureActive());

    recordReviewCollectionSucceeded();

    const summaryParts = [`${usableReviews.length} review(s) stored`];
  if (criticalPageCount > 0) summaryParts.push(`critical pass: ${criticalPageCount} page(s), ${criticalReviewCount} review(s)`);
  if (helpfulPageCount > 0) summaryParts.push(`helpful pass: ${helpfulPageCount} page(s), ${helpfulReviewCount} review(s)`);
  if (topStarPageCount > 0) summaryParts.push(`star pass: ${topStarPageCount} page(s), ${topStarReviewCount} review(s)`);
    if (zeroReviewPage) summaryParts.push("product has no reviews");
    if (skippedDateCount > 0) summaryParts.push(`${skippedDateCount} skipped (unparseable date)`);
    if (syncStatus === "partial") summaryParts.push("no storable reviews extracted");
    const summary = summaryParts.join("; ");
    if (syncStatus === "partial") {
      console.error(
        `[${ts()}] [ReviewVoc] ✗ sku=${productSku} partial after ${formatDuration(Date.now() - t0)} — ${summary}`
      );
      return writeReviewTaskLog(store, {
        orgId: product.orgId,
        productSku,
        productMarketplace,
        status: "failed",
        startTime,
        pageCount: pages.length,
        successCount: 0,
        criticalPageCount,
        criticalReviewCount,
        helpfulPageCount,
        helpfulReviewCount,
        topStarPageCount,
        topStarReviewCount,
        errorMessage: summary,
        retryable: true
      });
    }
    console.log(
      `[${ts()}] [ReviewVoc] ✓ sku=${productSku} done in ${formatDuration(Date.now() - t0)} — ${summary}`
    );

    return writeReviewTaskLog(store, {
      orgId: product.orgId,
      productSku,
      productMarketplace,
      status: "success",
      startTime,
      pageCount: pages.length,
      successCount: usableReviews.length,
      criticalPageCount,
      criticalReviewCount,
      helpfulPageCount,
      helpfulReviewCount,
      topStarPageCount,
      topStarReviewCount,
      errorMessage: skippedDateCount > 0 ? summary : null
    });
  } catch (error) {
    const abortError = abortErrorIfSignaled(options.signal);
    if (abortError) throw abortError;
    if (error instanceof DOMException && error.name === "AbortError") throw error;

    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `[${ts()}] [ReviewVoc] ✗ product=${productSku} FAILED after ${formatDuration(Date.now() - t0)}: ${message}`
    );

    const classified = classifyCollectionError(error);

    // ── Blocked / Throttled: per-product cooldown + process-wide breaker.
    if (isAmazonReviewBlockError(error) || classified.category === "blocked" || classified.category === "throttled") {
      const cooldownMs = Math.max(recordReviewCollectionBlocked(), classified.retryAfterMs ?? 0);
      if (productExisted) {
        try {
          const previous = store.getProductReviewSyncState(productId, options.organizationId);
          store.upsertProductReviewSyncState({
            productId,
            syncStatus: "failed",
            syncError: message,
            blockedCount: (previous?.blockedCount ?? 0) + 1,
            blockedUntil: new Date(Date.now() + cooldownMs).toISOString()
          });
        } catch {
          // Recording the block state must never mask the original failure.
        }
      }
      return writeReviewTaskLog(store, {
        orgId: resolveLogOrgId(store, productId, options),
        productSku,
        productMarketplace,
        status: "failed",
        startTime,
        pageCount: 0,
        successCount: 0,
        errorMessage: message,
        retryable: true,
        retryAfterMs: cooldownMs,
        errorCategory: isAmazonReviewBlockError(error) ? "blocked" : classified.category,
        httpStatus: classified.httpStatus ?? null
      });
    }

    if (error instanceof ReviewVocCooldownError) {
      return writeReviewTaskLog(store, {
        orgId: resolveLogOrgId(store, productId, options),
        productSku,
        productMarketplace,
        status: "failed",
        startTime,
        pageCount: 0,
        successCount: 0,
        errorMessage: error.message,
        retryable: true,
        retryAfterMs: error.retryAfterMs,
        deferredByCooldown: true,
        errorCategory: "blocked"
      });
    }

    // ── Any other failure: record state; terminal errors are not retried.
    if (productExisted) {
      try {
        store.upsertProductReviewSyncState({ productId, syncStatus: "failed", syncError: message });
      } catch {
        // Best effort — the failed log below is the source of truth.
      }
    }
    const terminal = error instanceof ReviewVocTerminalError;
    let retryable = !terminal;
    let retryAfterMs: number | undefined;
    if (classified.category === "proxy_exhausted") {
      retryable = true;
      retryAfterMs = proxyCooldownMs();
    } else if (classified.category === "redirect") {
      retryable = !terminal && hasConfiguredReviewProxy();
    } else if (classified.category === "signin" || classified.category === "not_found") {
      retryable = false;
    }
    return writeReviewTaskLog(store, {
      orgId: resolveLogOrgId(store, productId, options),
      productSku,
      productMarketplace,
      status: "failed",
      startTime,
      pageCount: 0,
      successCount: 0,
      errorMessage: message,
      retryable,
      retryAfterMs,
      errorCategory: classified.category,
      httpStatus: classified.httpStatus ?? null
    });
  }
}

function hasConfiguredReviewProxy(): boolean {
  const diagnostics = ProxyPool.getInstance().getDiagnostics();
  return diagnostics.configuredStaticProxies > 0 || diagnostics.dynamicApiConfigured;
}

function resolveLogOrgId(store: Store, productId: number, options: ReviewVocCollectionOptions): number {
  if (options.organizationId !== undefined) return options.organizationId;
  return store.getProduct(productId)?.orgId ?? 1;
}

/**
 * TTL skip is a completed no-op: the queue treats any non-failed result as
 * done, and the task-log schema has no skipped status. Returning a log-shaped
 * result without inserting a row keeps the skip out of the task history.
 */
function skippedReviewResult(
  orgId: number,
  productSku: string,
  productMarketplace: string | null,
  startTime: string,
  reason: string
): CollectJobResult {
  return {
    id: 0,
    orgId,
    taskType: REVIEW_TASK_LOG_TYPE,
    keywordId: null,
    keyword: productSku,
    marketplace: productMarketplace,
    status: "success",
    startTime,
    endTime: new Date().toISOString(),
    pageCount: 0,
    successCount: 0,
    failCount: 0,
    errorMessage: reason,
    retryCount: 0,
    createdAt: startTime
  };
}

function formatHoursAgo(iso: string): string {
  const hours = Math.max(0, (Date.now() - new Date(iso).getTime()) / 3_600_000);
  return hours < 1 ? `${Math.max(1, Math.round(hours * 60))}min` : `${Math.round(hours)}h`;
}

interface ReviewTaskLogInput {
  orgId: number;
  productSku: string;
  productMarketplace: string | null;
  status: "success" | "failed";
  startTime: string;
  pageCount: number;
  successCount: number;
  errorMessage: string | null;
  criticalPageCount?: number;
  criticalReviewCount?: number;
  helpfulPageCount?: number;
  topStarPageCount?: number;
  helpfulReviewCount?: number;
  topStarReviewCount?: number;
  retryable?: boolean;
  retryAfterMs?: number;
  deferredByCooldown?: boolean;
  errorCategory?: string | null;
  httpStatus?: number | null;
}

function writeReviewTaskLog(store: Store, input: ReviewTaskLogInput): CollectJobResult {
  const log = insertTaskLogWithTelemetry(store, {
    orgId: input.orgId,
    taskType: REVIEW_TASK_LOG_TYPE,
    keywordId: null,
    keyword: input.productSku,
    marketplace: input.productMarketplace,
    status: input.status,
    startTime: input.startTime,
    endTime: new Date().toISOString(),
    pageCount: input.pageCount,
    successCount: input.successCount,
    criticalPageCount: input.criticalPageCount ?? null,
    criticalReviewCount: input.criticalReviewCount ?? null,
    helpfulPageCount: input.helpfulPageCount ?? null,
    helpfulReviewCount: input.helpfulReviewCount ?? null,
    topStarPageCount: input.topStarPageCount ?? null,
    topStarReviewCount: input.topStarReviewCount ?? null,
    failCount: input.status === "failed" ? 1 : 0,
    errorMessage: input.errorMessage,
    retryCount: 0,
    errorCategory: input.errorCategory ?? null,
    httpStatus: input.httpStatus ?? null
  });
  if (input.status !== "failed") return log;
  // The queue retries a failed log unless retryable is explicitly false, and
  // only honours a delay when retryAfterMs is finite — otherwise it falls
  // through to the generic backoff. A failed result always states retryable.
  // A retry delay is attached only for a retryable failure that supplied one,
  // so a terminal failure can never carry a delay the queue would ignore.
  const retryable = input.retryable !== false;
  const retryAfterMs = retryable && input.retryAfterMs !== undefined && Number.isFinite(input.retryAfterMs)
    ? Math.max(0, input.retryAfterMs)
    : undefined;
  return {
    ...log,
    retryable,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(input.deferredByCooldown ? { deferredByCooldown: true } : {})
  };
}
