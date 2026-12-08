import {
  analyzeCategorySignals,
  buildCompetitorActionInsights,
  buildCategoryActivityEvents,
  buildBrandMatrixSnapshots,
  buildCategoryReportMarkdown,
  computeBrandConcentration,
  decorateBestsellerSnapshots,
  describeRankCoverageGaps,
  type BestSellerProductInput,
  type CategoryMonitor,
  type CollectTaskLog
} from "@amazon-monitor/shared";
import { PlaywrightAmazonBestSellerCollector, runLimitedConcurrency } from "./amazon-collector.js";
import { abortErrorIfSignaled, type AbortableCollectOptions, throwIfAborted } from "./amazon/abort.js";
import {
  buildCategoryBsrRankHistory,
  dedupeProductsByAsin,
  normalizeBestSellerPageRanks,
  preserveKnownCommercialFields,
  strictBsrRankCoverageIssue,
  totalPageRetryCount
} from "./category-pipeline-helpers.js";
import { formatDuration, ts } from "./log.js";
import { resolveCollectionDataSource } from "./collection-provenance.js";
import { generateInsightEvents } from "./insights/insight-event-generator.js";
import { evaluateDueInsightEventReviews } from "./insights/review-evaluator.js";
import type { Store } from "./store.js";
import { insertTaskLogWithTelemetry } from "./store/operational-store.js";
import { isoDate } from "./pipeline.js";
import { buildDailyReportVocSection } from "./report-voc-section.js";
import {
  brandConcentrationThresholdPoints,
  intEnv,
  opportunityMinProducts,
  opportunityRatingFloor,
  proxyCooldownMs
} from "./amazon/config.js";
import { createDetailRetryHooks } from "./amazon/detail-retry.js";
import { ProxyPool } from "./amazon/proxy-pool.js";
import { classifyCollectionError } from "./amazon/retry.js";
import type { CollectionPhaseStats } from "./amazon/types.js";
import { collectionPausedForMs, recordCollectionBlocked, recordCollectionSucceeded } from "./collect-breaker.js";
import type { CollectJobResult } from "./worker-types.js";

/**
 * 类目采集数据质量分级阈值（与 CLAUDE.md 文档约定一致）：
 * TopN 采集率 >=95% 判定 ok，>=80% 判定 partial（仍保存），<80% 判定 fail（抛 StrictBsrCountError）。
 */
const BSR_QUALITY_OK_RATIO = 0.95;
const BSR_QUALITY_PARTIAL_RATIO = 0.8;

export interface CollectedBestSellerPage {
  pageNo: number;
  products: BestSellerProductInput[];
  url: string;
  retryCount?: number;
}

export interface AmazonBestSellerCollector {
  collect(category: CategoryMonitor, date: string, options?: AbortableCollectOptions): Promise<CollectedBestSellerPage[]>;
}

export interface CategoryCollectionOptions {
  collector?: AmazonBestSellerCollector;
  signal?: AbortSignal;
  forceRefresh?: boolean;
  ignoreCooldown?: boolean;
  organizationId?: number;
  dataSource?: string;
  ensureActive?: () => void;
  /**
   * Epoch ms after which the collector stops starting new pages/products so the
   * worker's wall-clock deadline is not hit with nothing stored. `undefined`
   * for CLI runs, which stay unbounded.
   */
  deadlineAt?: number;
}

const defaultCategoryCollector = new PlaywrightAmazonBestSellerCollector();

class StrictBsrCountError extends Error {
  actualCount: number;
  expectedCount: number;
  uniqueAsinCount: number;
  uniqueRankCount: number;
  minRank: number | null;
  maxRank: number | null;
  pageCount: number;
  retryCount: number;

  constructor(category: CategoryMonitor, pages: CollectedBestSellerPage[], products: BestSellerProductInput[], reason?: string) {
    const pageCounts = pages.map((page) => `p${page.pageNo}=${page.products.length}`).join(", ") || "none";
    const ranks = products.map((product) => product.rank);
    const detail = describeRankCoverageGaps(ranks, category.crawlTopN);
    const strictReason = reason ?? `expected ${category.crawlTopN}, collected ${products.length}.${detail ? ` ${detail}` : ""}`;
    super(`Amazon Best Sellers strict count failed for "${category.name}": ${strictReason}. Page counts: ${pageCounts}.`);
    this.actualCount = products.length;
    this.expectedCount = category.crawlTopN;
    this.uniqueAsinCount = new Set(products.map((product) => product.asin)).size;
    this.uniqueRankCount = new Set(ranks).size;
    this.minRank = ranks.length ? Math.min(...ranks) : null;
    this.maxRank = ranks.length ? Math.max(...ranks) : null;
    this.pageCount = pages.length;
    this.retryCount = totalPageRetryCount(pages);
  }
}

export async function runCategoryCollectionForAll(
  store: Store,
  date = isoDate(),
  options: CategoryCollectionOptions = {}
): Promise<CollectJobResult[]> {
  const categories = store.listCategoryMonitors({ orgId: options.organizationId, status: "enabled" });
  const logs = await runLimitedConcurrency(categories, categoryCollectionConcurrency(), async (category) => {
    if (options.ignoreCooldown !== true && collectionPausedForMs("category_collect", category.marketplace) > 0) {
      return null;
    }
    return runCategoryCollectionForMonitor(store, category.id, date, options);
  });

  return logs.filter((log): log is CollectJobResult => log !== null);
}

export async function runCategoryCollectionForMonitor(
  store: Store,
  categoryId: number,
  date = isoDate(),
  options: CategoryCollectionOptions = {}
): Promise<CollectJobResult> {
  const category = store.getCategoryMonitor(categoryId, options.organizationId);
  if (!category) {
    throw new Error(`Category monitor ${categoryId} not found`);
  }

  const startTime = new Date().toISOString();
  const t0 = Date.now();
  const collector = options.collector ?? defaultCategoryCollector;
  const phaseStats: { value: CollectionPhaseStats | null } = { value: null };

  try {
    ensureCollectionActive(options);
    const pausedForMs = options.ignoreCooldown === true
      ? 0
      : collectionPausedForMs("category_collect", category.marketplace);
    if (pausedForMs > 0) {
      const pauseReason = `Category collection paused for ${category.marketplace} after repeated blocks; retry in ${formatDuration(pausedForMs)}`;
      console.warn(`[${ts()}] [Pipeline] - Category "${category.name}" marketplace=${category.marketplace} paused: ${pauseReason}`);
      const log = insertTaskLogWithTelemetry(store, {
        orgId: category.orgId,
        taskType: "category_collect",
        keywordId: null,
        keyword: category.name,
        marketplace: category.marketplace,
        status: "failed",
        startTime,
        endTime: new Date().toISOString(),
        pageCount: 0,
        successCount: 0,
        failCount: 1,
        errorMessage: pauseReason,
        retryCount: 0,
        errorCategory: "blocked"
      });
      if (!hasOkCategoryBsrSnapshot(store, category.id, date)) {
        store.markCategoryCollection(category.id, "failed");
      }
      return {
        ...log,
        retryable: true,
        retryAfterMs: pausedForMs,
        deferredByCooldown: true
      };
    }

    console.log(`[${ts()}] [Pipeline] Collecting category="${category.name}" marketplace=${category.marketplace} topN=${category.crawlTopN}...`);
    const pages = await collector.collect(category, date, {
      signal: options.signal,
      forceRefresh: options.forceRefresh,
      deadlineAt: options.deadlineAt,
      onPhaseStats: (stats) => {
        phaseStats.value = stats;
      },
      detailRetry: createDetailRetryHooks(store, { orgId: category.orgId, forceRefresh: options.forceRefresh })
    });
    ensureCollectionActive(options);
    const t1 = Date.now();
    console.log(`[${ts()}] [Pipeline] Crawl done in ${formatDuration(t1 - t0)} — ${pages.length} pages, processing products...`);
    const retryCount = totalPageRetryCount(pages);
    const products = dedupeProductsByAsin(
      pages
        .reduce<{ items: BestSellerProductInput[]; seenCount: number }>(
          (state, page) => {
            const normalized = normalizeBestSellerPageRanks(page.products, state.seenCount);
            return {
              items: [...state.items, ...normalized],
              seenCount: state.seenCount + normalized.length
            };
          },
          { items: [], seenCount: 0 }
        )
        .items
        .filter((product) => product.rank >= 1)
        .sort((a, b) => a.rank - b.rank)
        .slice(0, category.crawlTopN)
    );

    // Data quality grading: save partial data instead of failing hard
    const ratio = category.crawlTopN > 0 ? products.length / category.crawlTopN : 1;
    let dataQuality: "ok" | "partial";
    if (ratio >= BSR_QUALITY_OK_RATIO) {
      dataQuality = "ok";
    } else if (ratio >= BSR_QUALITY_PARTIAL_RATIO) {
      dataQuality = "partial";
    } else {
      throw new StrictBsrCountError(category, pages, products);
    }
    const rankCoverageIssue = strictBsrRankCoverageIssue(products, category.crawlTopN);
    if (rankCoverageIssue) {
      // Coverage gaps (missing ranks, duplicates) degrade quality to partial,
      // but still save the data so we don't lose everything for one gap.
      dataQuality = "partial";
    }
    const collectedAt = new Date().toISOString();
    const dataSource = resolveCollectionDataSource(options.dataSource, options.collector !== undefined);
    const decoratedSnapshots = decorateBestsellerSnapshots({
      categoryId: category.id,
      categoryName: category.name,
      marketplace: category.marketplace,
      snapshotDate: date,
      products
    }).map((snapshot) => ({
      ...snapshot,
      dataSource,
      lastSyncedAt: collectedAt,
      syncStatus: dataQuality === "partial" ? "partial" as const : "success" as const
    }));

    if (decoratedSnapshots.length === 0) {
      throw new Error(`No Amazon Best Sellers products collected for "${category.name}".`);
    }

    const previous = store.getPreviousCategorySnapshots(category.id, date, category.orgId);
    const snapshots = preserveKnownCommercialFields(decoratedSnapshots, previous);
    const t2 = Date.now();
    console.log(`[${ts()}] [Pipeline] Processing done in ${formatDuration(t2 - t1)} — ${snapshots.length} products, analyzing & storing...`);
    const brandMatrix = buildBrandMatrixSnapshots({
      category,
      date,
      today: snapshots,
      yesterday: previous
    });
    const signals = analyzeCategorySignals({
      brandConcentrationThresholdPoints: brandConcentrationThresholdPoints(),
      category,
      date,
      today: snapshots,
      yesterday: previous
    });
    const activityEvents = buildCategoryActivityEvents({
      category,
      date,
      today: snapshots,
      yesterday: previous,
      brandMatrix
    });
    // Promo density comes from the snapshots collected in this run.
    const promoDensity = snapshots.length > 0
      ? {
        cardCount: snapshots.length,
        couponCount: snapshots.filter((snapshot) => Boolean(snapshot.couponText)).length,
        dealCount: snapshots.filter((snapshot) => Boolean(snapshot.dealBadge)).length,
        badgeCount: snapshots.filter((snapshot) => Boolean(snapshot.cardBadge)).length
      }
      : null;
    const brandConcentration = computeBrandConcentration(
      snapshots.map((snapshot) => ({ brand: snapshot.brand, rank: snapshot.rank }))
    ).map((point) => {
      const previousPoint = previous.length > 0
        ? computeBrandConcentration(previous.map((snapshot) => ({ brand: snapshot.brand, rank: snapshot.rank })), [point.limit])[0]
        : null;
      return { ...point, previousCr3: previousPoint?.cr3 ?? null };
    });
    const report = buildCategoryReportMarkdown({
      date,
      category,
      snapshots,
      brandMatrix,
      signals,
      activityEvents,
      promoDensity,
      brandConcentration,
    opportunityThresholds: {
      ratingFloor: opportunityRatingFloor(),
      minProducts: opportunityMinProducts()
    },
      coverage: {
        collected: snapshots.length,
        target: category.crawlTopN,
        quality: dataQuality,
        gaps: dataQuality === "ok"
          ? null
          : describeRankCoverageGaps(snapshots.map((snapshot) => snapshot.rank), category.crawlTopN)
      }
    });
    // Attach what buyers complain about for the tracked competitors currently in the
    // category (plus the comparison with our own reviews); skipped when no VOC exists.
    const vocSection = buildDailyReportVocSection(store, {
      orgId: category.orgId,
      asins: snapshots.slice(0, 30).map((snapshot) => snapshot.asin),
      date
    });
    const reportWithCompetitorVoc = vocSection ? `${report}\n${vocSection}` : report;

    ensureCollectionActive(options);

    // Wrap all writes in a single transaction to maintain consistency
    store.runInTransaction(() => {
      store.deleteCategorySnapshotsForDate(category.id, date);
      store.insertCategorySnapshots(snapshots);
      store.replaceBsrRankHistoryForDate({
        sourceType: "category_bestseller",
        sourceId: category.id,
        date,
        items: buildCategoryBsrRankHistory(category, snapshots)
      });
      const rankChanges = store.listBsrRankChanges({ date, sourceType: "category_bestseller", sourceId: category.id });
      store.replaceCompetitorActionInsights({
        sourceType: "category_bestseller",
        sourceId: category.id,
        date,
        items: buildCompetitorActionInsights({
          date,
          bsrChanges: rankChanges,
          activityEvents
        })
      });
      store.upsertProductMasterFromCategorySnapshots(snapshots);
      store.upsertCompetitorsFromCategorySnapshots(snapshots, activityEvents, category.orgId);
      // Review validation of previous snapshots can depend on the newly stored review counts.
      const { snapshots: collectionSnapshots, previousSnapshots } = store.getCategoryCollectionSnapshots(category.id, date, category.orgId);
      store.replaceProductPriceHistoryForDate(category.id, date, snapshots, previousSnapshots);
      store.replaceBrandMatrix(category.id, date, brandMatrix);
      store.replaceCategorySignals(category.id, date, signals);
      store.replaceCategoryActivityEvents(category.id, date, activityEvents);
      store.saveCategoryReport(date, category.id, reportWithCompetitorVoc);
      const scope = { categoryId: category.id, orgId: category.orgId };
      const collectionEvidence = {
        snapshots: collectionSnapshots,
        brands: store.listBrandMatrix({ ...scope, date })
      };
      generateInsightEvents(store, date, {
        ...scope,
        collectionEvidence: { ...collectionEvidence, rankChanges, previousSnapshots }
      });
      evaluateDueInsightEventReviews(store, date, { ...scope, collectionEvidence });
    }, () => ensureCollectionActive(options));

    ensureCollectionActive(options);
    // Record BSR quality for partial collections
    if (dataQuality === "partial") {
      const issueParts: string[] = [];
      if (ratio < 1) {
        issueParts.push(`Collected ${products.length}/${category.crawlTopN} (${Math.round(ratio * 100)}%)`);
      }
      if (rankCoverageIssue) {
        issueParts.push(rankCoverageIssue);
      }
      store.recordBsrSnapshotQuality({
        snapshotDate: date,
        sourceType: "category_bestseller",
        sourceId: category.id,
        sourceName: category.name,
        marketplace: category.marketplace,
        category: category.name,
        expectedCount: category.crawlTopN,
        actualCount: products.length,
        uniqueAsinCount: new Set(products.map((p) => p.asin)).size,
        uniqueRankCount: new Set(products.map((p) => p.rank)).size,
        minRank: products.length ? Math.min(...products.map((p) => p.rank)) : null,
        maxRank: products.length ? Math.max(...products.map((p) => p.rank)) : null,
        qualityStatus: "partial",
        issue: issueParts.join("; ")
      });
    }

    const totalMs = Date.now() - t0;
    console.log(`[${ts()}] [Pipeline] ✓ Category "${category.name}" stored in ${formatDuration(Date.now() - t2)}. Total: ${formatDuration(totalMs)} (${snapshots.length} products, quality=${dataQuality})`);

    const log = insertTaskLogWithTelemetry(store, {
      orgId: category.orgId,
      taskType: "category_collect",
      keywordId: null,
      keyword: category.name,
      marketplace: category.marketplace,
      status: "success",
      startTime,
      endTime: new Date().toISOString(),
      pageCount: pages.length,
      successCount: snapshots.length,
      failCount: 0,
      errorMessage: dataQuality === "partial" ? `Partial data: ${products.length}/${category.crawlTopN} collected` : null,
      retryCount,
      listMs: phaseStats.value?.listMs ?? null,
      detailMs: phaseStats.value?.detailMs ?? null,
      cardCount: phaseStats.value?.cardCount ?? null,
      detailCount: phaseStats.value?.detailCount ?? null,
      detailBreakerTripped: phaseStats.value?.detailBreakerTripped ?? null,
      zipVerified: phaseStats.value?.zipVerified ?? null
    });
    ensureCollectionActive(options);
    recordCollectionSucceeded("category_collect", category.marketplace);
    store.markCategoryCollection(category.id, "success");
    return log;
  } catch (error) {
    // Don't log aborted jobs as failures — the worker handles that
    const abortError = abortErrorIfSignaled(options.signal);
    if (abortError) throw abortError;
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    const totalMs = Date.now() - t0;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${ts()}] [Pipeline] ✗ Category "${category.name}" FAILED after ${formatDuration(totalMs)}: ${message}`);
    if (error instanceof StrictBsrCountError) {
      store.recordBsrSnapshotQuality({
        snapshotDate: date,
        sourceType: "category_bestseller",
        sourceId: category.id,
        sourceName: category.name,
        marketplace: category.marketplace,
        category: category.name,
        expectedCount: error.expectedCount,
        actualCount: error.actualCount,
        uniqueAsinCount: error.uniqueAsinCount,
        uniqueRankCount: error.uniqueRankCount,
        minRank: error.minRank,
        maxRank: error.maxRank,
        qualityStatus: error.actualCount > 0 ? "partial" : "empty",
        issue: error.message
      });
    }

    const classified = classifyCollectionError(error);
    let retryable = classified.retryable;
    let retryAfterMs = classified.retryAfterMs;
    if (classified.category === "blocked" || classified.category === "throttled") {
      retryable = true;
      retryAfterMs = recordCollectionBlocked("category_collect", category.marketplace, {
        retryAfterMs: classified.retryAfterMs
      });
    } else if (classified.category === "proxy_exhausted") {
      retryable = true;
      retryAfterMs = Math.max(proxyCooldownMs(), retryAfterMs ?? 0);
    } else if (classified.category === "redirect") {
      retryable = hasConfiguredCategoryProxy();
      retryAfterMs = retryable ? retryAfterMs : undefined;
    } else if (error instanceof StrictBsrCountError) {
      retryable = true;
    }
    const normalizedRetryAfterMs =
      retryable && retryAfterMs !== undefined && Number.isFinite(retryAfterMs)
        ? Math.max(0, retryAfterMs)
        : undefined;

    const log = insertTaskLogWithTelemetry(store, {
      orgId: category.orgId,
      taskType: "category_collect",
      keywordId: null,
      keyword: category.name,
      marketplace: category.marketplace,
      status: "failed",
      startTime,
      endTime: new Date().toISOString(),
      pageCount: error instanceof StrictBsrCountError ? error.pageCount : Math.ceil(category.crawlTopN / 50),
      successCount: error instanceof StrictBsrCountError ? error.actualCount : 0,
      failCount: 1,
      errorMessage: message,
      retryCount: error instanceof StrictBsrCountError ? error.retryCount : 0,
      listMs: phaseStats.value?.listMs ?? null,
      detailMs: phaseStats.value?.detailMs ?? null,
      cardCount: phaseStats.value?.cardCount ?? null,
      detailCount: phaseStats.value?.detailCount ?? null,
      errorCategory: classified.category,
      httpStatus: classified.httpStatus ?? null,
      detailBreakerTripped: phaseStats.value?.detailBreakerTripped ?? null,
      zipVerified: phaseStats.value?.zipVerified ?? null
    });
    if (!hasOkCategoryBsrSnapshot(store, category.id, date)) {
      store.markCategoryCollection(category.id, "failed");
    }
    return {
      ...log,
      retryable,
      ...(normalizedRetryAfterMs === undefined ? {} : { retryAfterMs: normalizedRetryAfterMs })
    };
  }
}

function hasConfiguredCategoryProxy(): boolean {
  const diagnostics = ProxyPool.getInstance().getDiagnostics();
  return diagnostics.configuredStaticProxies > 0 || diagnostics.dynamicApiConfigured;
}

function hasOkCategoryBsrSnapshot(store: Store, categoryId: number, date: string): boolean {
  return (
    store.listBsrSnapshotQuality({
      date,
      sourceType: "category_bestseller",
      sourceId: categoryId,
      qualityStatus: "ok",
      limit: 1
    }).length > 0
  );
}

function categoryCollectionConcurrency(): number {
  return intEnv("AMAZON_COLLECT_CATEGORY_CONCURRENCY", 1, 1, 10);
}

function ensureCollectionActive(options: CategoryCollectionOptions): void {
  throwIfAborted(options.signal);
  options.ensureActive?.();
}

export { normalizeBestSellerPageRanks };
