import { isoDate, type CollectTaskLog, type CollectedReview, type CompetitorReviewSyncState } from "@amazon-monitor/shared";
import { abortErrorIfSignaled, throwIfAborted } from "./amazon/abort.js";
import { runLimitedConcurrency } from "./amazon/concurrency.js";
import {
  competitorVocMaxTargets,
  proxyCooldownMs,
  reviewCollectionConcurrency,
  reviewSyncTtlHours
} from "./amazon/config.js";
import { formatDuration, ts } from "./log.js";
import {
  PlaywrightAmazonReviewCollector,
  type AmazonReviewCollector,
  type ReviewCollectTarget
} from "./amazon/review-collector.js";
import { ProxyPool } from "./amazon/proxy-pool.js";
import { classifyCollectionError, isAmazonReviewBlockError } from "./amazon/retry.js";
import {
  recordReviewCollectionBlocked,
  recordReviewCollectionSucceeded,
  reviewCollectionPausedForMs
} from "./review-voc-pipeline.js";
import type { Store } from "./store.js";
import { insertTaskLogWithTelemetry } from "./store/operational-store.js";
import type { CollectJobResult } from "./worker-types.js";

export interface CompetitorVocCollectionOptions {
  collector?: AmazonReviewCollector;
  signal?: AbortSignal;
  forceRefresh?: boolean;
  /** Explicitly bypass active cooldown/breaker windows (manual CLI override only). */
  ignoreCooldown?: boolean;
  organizationId?: number;
  /** Worker lease guard: throws AbortError once the job lease is gone. */
  ensureActive?: () => void;
  /** Explicit ASINs override the automatic "top competitors" selection. */
  asins?: string[];
  limit?: number;
}

const TASK_LOG_TYPE = "competitor_voc_collect";
const DATA_SOURCE = "amazon_playwright";
const defaultCollector = new PlaywrightAmazonReviewCollector();

const TIER_ORDER: Record<string, number> = { core: 0, rising: 1, activity: 2, watch: 3 };

export interface CompetitorVocTarget {
  /** Competitor pool row id, used when this target is queued as a worker job. */
  id?: number;
  asin: string;
  marketplace: string;
}

function syncTtlMs(): number {
  return reviewSyncTtlHours() * 3_600_000;
}

function syncStateFresh(state: CompetitorReviewSyncState | null): boolean {
  if (!state?.lastSuccessAt) return false;
  const ageMs = Date.now() - new Date(state.lastSuccessAt).getTime();
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs < syncTtlMs();
}

function syncStateBlockedForMs(state: CompetitorReviewSyncState | null): number {
  if (!state?.blockedUntil) return -1;
  return new Date(state.blockedUntil).getTime() - Date.now();
}

/**
 * Pick which competitors get a review pass.
 *
 * Own-product reviews answer "what do buyers say about us"; competitor reviews
 * answer "what do buyers complain about them", which is only worth the extra
 * review-page visits for the competitors the operator actually tracks — hence the
 * tier/rank ordering and the small default cap.
 */
export function selectCompetitorVocTargets(
  store: Store,
  orgId: number,
  options: { asins?: string[]; limit?: number } = {}
): CompetitorVocTarget[] {
  const limit = Math.max(1, options.limit ?? competitorVocMaxTargets());
  if (options.asins?.length) {
    const competitors = store.listCompetitors({ orgId, asins: options.asins });
    const byAsin = new Map(competitors.map((item) => [item.asin, item]));
    return options.asins
      .map((asin) => byAsin.get(asin))
      .filter((item): item is NonNullable<typeof item> => Boolean(item?.asin && item?.marketplace))
      .slice(0, limit)
      .map((item) => ({ id: item.id, asin: item.asin, marketplace: item.marketplace }));
  }
  return store
    .listCompetitorReviewCandidates(orgId)
    .filter((item) => item.asin.trim().length > 0 && item.marketplace.trim().length > 0)
    .sort((left, right) => {
      const tierDelta = (TIER_ORDER[left.competitorTier] ?? 9) - (TIER_ORDER[right.competitorTier] ?? 9);
      if (tierDelta !== 0) return tierDelta;
      return (left.latestRank ?? Number.MAX_SAFE_INTEGER) - (right.latestRank ?? Number.MAX_SAFE_INTEGER);
    })
    .slice(0, limit)
    .map((item) => ({ id: item.id, asin: item.asin, marketplace: item.marketplace }));
}

interface CompetitorTaskLogInput {
  orgId: number;
  target: CompetitorVocTarget;
  status: "success" | "failed";
  startTime: string;
  pageCount: number;
  successCount: number;
  errorMessage: string | null;
  retryable?: boolean;
  retryAfterMs?: number;
  deferredByCooldown?: boolean;
  errorCategory?: string | null;
  httpStatus?: number | null;
}

function writeTaskLog(store: Store, input: CompetitorTaskLogInput): CollectJobResult {
  const log = insertTaskLogWithTelemetry(store, {
    orgId: input.orgId,
    taskType: TASK_LOG_TYPE,
    keywordId: null,
    keyword: `ASIN ${input.target.asin}`,
    marketplace: input.target.marketplace,
    status: input.status,
    startTime: input.startTime,
    endTime: new Date().toISOString(),
    pageCount: input.pageCount,
    successCount: input.successCount,
    failCount: input.status === "failed" ? 1 : 0,
    errorMessage: input.errorMessage,
    retryCount: 0,
    errorCategory: input.errorCategory ?? null,
    httpStatus: input.httpStatus ?? null
  });
  if (input.status !== "failed") return log;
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

/** Collect competitor reviews for one ASIN, honouring freshness and cooldowns. */
export async function runCompetitorVocCollectionForTarget(
  store: Store,
  target: CompetitorVocTarget,
  date = isoDate(),
  options: CompetitorVocCollectionOptions = {}
): Promise<CollectJobResult | null> {
  const orgId = options.organizationId ?? 1;
  const startTime = new Date().toISOString();
  const ensureActive = () => {
    throwIfAborted(options.signal);
    options.ensureActive?.();
  };
  const collector = options.collector ?? defaultCollector;

  ensureActive();
  const pausedForMs = reviewCollectionPausedForMs();
  if (pausedForMs > 0 && options.ignoreCooldown !== true) {
    const errorMessage = `Competitor review collection paused after repeated blocks; retry in ${formatDuration(pausedForMs)}`;
    console.log(`[${ts()}] [CompetitorVoc] - asin=${target.asin} paused for ${formatDuration(pausedForMs)} after repeated blocks`);
    return writeTaskLog(store, {
      orgId,
      target,
      status: "failed",
      startTime,
      pageCount: 0,
      successCount: 0,
      errorMessage,
      retryable: true,
      retryAfterMs: pausedForMs,
      deferredByCooldown: true,
      errorCategory: "blocked"
    });
  }

  const syncState = store.getCompetitorReviewSyncState(orgId, target.marketplace, target.asin);
  if (options.forceRefresh !== true && syncStateFresh(syncState)) {
    console.log(`[${ts()}] [CompetitorVoc] - asin=${target.asin} skipped: within freshness TTL`);
    return null;
  }
  const blockedForMs = syncStateBlockedForMs(syncState);
  if (blockedForMs > 0 && options.ignoreCooldown !== true) {
    const errorMessage = `Competitor review collection for ${target.asin} is cooling down after a block; retry in ${formatDuration(blockedForMs)}`;
    console.log(`[${ts()}] [CompetitorVoc] - asin=${target.asin} cooling down for ${formatDuration(blockedForMs)}`);
    return writeTaskLog(store, {
      orgId,
      target,
      status: "failed",
      startTime,
      pageCount: 0,
      successCount: 0,
      errorMessage,
      retryable: true,
      retryAfterMs: blockedForMs,
      deferredByCooldown: true,
      errorCategory: "blocked"
    });
  }

  store.upsertCompetitorReviewSyncState({
    orgId,
    marketplace: target.marketplace,
    asin: target.asin,
    lastAttemptAt: new Date().toISOString()
  });

  try {
    console.log(`[${ts()}] [CompetitorVoc] Collecting reviews for asin=${target.asin} marketplace=${target.marketplace}...`);
    const collectTarget: ReviewCollectTarget = { asin: target.asin, marketplace: target.marketplace };
    const pages = await collector.collect(collectTarget, date, {
      signal: options.signal,
      forceRefresh: options.forceRefresh
    });
    ensureActive();

    const collected = pages.flatMap((page) => page.reviews);
    const usable = collected.filter((review): review is CollectedReview & { reviewDate: string } => review.reviewDate !== null);
    const skippedDateCount = collected.length - usable.length;
    const syncedAt = new Date().toISOString();

    store.writeCompetitorReviewSamples({
      orgId,
      marketplace: target.marketplace,
      asin: target.asin,
      snapshotDate: date,
      samples: usable.map((review) => ({
        reviewDate: review.reviewDate,
        externalReviewId: review.externalReviewId,
        rating: review.rating,
        title: review.title,
        body: review.body,
        reviewerName: review.reviewerName,
        variant: review.variant,
        verifiedPurchase: review.verifiedPurchase,
        helpfulVotes: review.helpfulVotes,
        dataSource: DATA_SOURCE,
        lastSyncedAt: syncedAt,
        syncStatus: "success" as const
      }))
    });
    store.upsertCompetitorReviewSyncState({
      orgId,
      marketplace: target.marketplace,
      asin: target.asin,
      lastAttemptAt: syncedAt,
      lastSuccessAt: syncedAt,
      reviewCount: usable.length,
      syncStatus: "success",
      syncError: null,
      blockedUntil: null
    });
    recordReviewCollectionSucceeded();

    const summary = [
      `${usable.length} review(s) stored`,
      skippedDateCount > 0 ? `${skippedDateCount} skipped (unparseable date)` : null
    ].filter(Boolean).join("; ");
    console.log(`[${ts()}] [CompetitorVoc] ✓ asin=${target.asin} ${summary}`);
    return writeTaskLog(store, {
      orgId,
      target,
      status: "success",
      startTime,
      pageCount: pages.length,
      successCount: usable.length,
      errorMessage: skippedDateCount > 0 ? summary : null
    });
  } catch (error) {
    const abortError = abortErrorIfSignaled(options.signal);
    if (abortError) throw abortError;
    if (error instanceof DOMException && error.name === "AbortError") throw error;

    const message = error instanceof Error ? error.message : String(error);
    const classified = classifyCollectionError(error);
    let retryable = classified.category !== "signin" && classified.category !== "not_found";
    let retryAfterMs = classified.retryAfterMs;

    if (isAmazonReviewBlockError(error) || classified.category === "blocked" || classified.category === "throttled") {
      retryable = true;
      const cooldownMs = Math.max(recordReviewCollectionBlocked(), classified.retryAfterMs ?? 0);
      retryAfterMs = cooldownMs;
      store.upsertCompetitorReviewSyncState({
        orgId,
        marketplace: target.marketplace,
        asin: target.asin,
        syncStatus: "failed",
        syncError: message,
        blockedUntil: new Date(Date.now() + cooldownMs).toISOString()
      });
      console.error(
        `[${ts()}] [CompetitorVoc] ✗ asin=${target.asin} blocked; cooling down ${formatDuration(cooldownMs)}: ${message}`
      );
    } else {
      if (classified.category === "proxy_exhausted") {
        retryable = true;
        retryAfterMs = proxyCooldownMs();
      } else if (classified.category === "redirect") {
        retryable = hasConfiguredCompetitorProxy();
        retryAfterMs = retryable ? retryAfterMs : undefined;
      }
      store.upsertCompetitorReviewSyncState({
        orgId,
        marketplace: target.marketplace,
        asin: target.asin,
        syncStatus: "failed",
        syncError: message
      });
      console.error(`[${ts()}] [CompetitorVoc] ✗ asin=${target.asin} failed: ${message}`);
    }
    return writeTaskLog(store, {
      orgId,
      target,
      status: "failed",
      startTime,
      pageCount: 0,
      successCount: 0,
      errorMessage: message,
      retryable,
      retryAfterMs,
      errorCategory: isAmazonReviewBlockError(error) ? "blocked" : classified.category,
      httpStatus: classified.httpStatus ?? null
    });
  }
}

function hasConfiguredCompetitorProxy(): boolean {
  const diagnostics = ProxyPool.getInstance().getDiagnostics();
  return diagnostics.configuredStaticProxies > 0 || diagnostics.dynamicApiConfigured;
}

/** Collect competitor reviews for the top tracked competitors (bounded concurrency). */
export async function runCompetitorVocCollection(
  store: Store,
  date = isoDate(),
  options: CompetitorVocCollectionOptions = {}
): Promise<CollectJobResult[]> {
  const orgId = options.organizationId ?? 1;
  const targets = selectCompetitorVocTargets(store, orgId, options);
  if (targets.length === 0) {
    console.log(`[${ts()}] [CompetitorVoc] No competitors to collect`);
    return [];
  }
  const results = await runLimitedConcurrency(targets, reviewCollectionConcurrency(), (target) => {
    if (options.ignoreCooldown !== true && reviewCollectionPausedForMs() > 0) {
      return Promise.resolve(null);
    }
    return runCompetitorVocCollectionForTarget(store, target, date, { ...options, organizationId: orgId });
  });
  return results.filter((log): log is CollectJobResult => log !== null);
}
