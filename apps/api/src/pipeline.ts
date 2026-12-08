import {
  analyzeDailyChanges,
  buildCompetitorActionInsights,
  buildDailyReportMarkdown,
  decorateSnapshotRanks,
  isoDate,
  selectSpecificBestsellerRank,
  summarizePriceBand,
  type BsrRankHistory,
  type CollectTaskLog,
  type KeywordMonitor,
  type KeywordSerpSummary,
  type SerpSnapshot
} from "@amazon-monitor/shared";
import { PlaywrightAmazonSearchCollector, runLimitedConcurrency, type AmazonSearchCollector } from "./amazon-collector.js";
import { abortErrorIfSignaled, throwIfAborted } from "./amazon/abort.js";
import { adsPressureThresholdPoints, intEnv, proxyCooldownMs } from "./amazon/config.js";
import { createDetailRetryHooks } from "./amazon/detail-retry.js";
import { ProxyPool } from "./amazon/proxy-pool.js";
import { classifyCollectionError } from "./amazon/retry.js";
import type { CollectionPhaseStats } from "./amazon/types.js";
import { collectionPausedForMs, recordCollectionBlocked, recordCollectionSucceeded } from "./collect-breaker.js";
import { resolveCollectionDataSource } from "./collection-provenance.js";
import { generateKeywordSnapshotDiffEvents } from "./insights/keyword-snapshot-diff-generator.js";
import { formatDuration, ts } from "./log.js";
import { buildDailyReportVocSection } from "./report-voc-section.js";
import type { Store } from "./store.js";
import { insertTaskLogWithTelemetry } from "./store/operational-store.js";
import type { CollectJobResult } from "./worker-types.js";

export interface CollectionOptions {
  collector?: AmazonSearchCollector;
  signal?: AbortSignal;
  forceRefresh?: boolean;
  ignoreCooldown?: boolean;
  dataSource?: string;
  ensureActive?: () => void;
  /**
   * Epoch ms after which the collector stops starting new pages/products so the
   * worker's wall-clock deadline is not hit with nothing stored. `undefined`
   * for CLI runs, which stay unbounded.
   */
  deadlineAt?: number;
}

const defaultCollector = new PlaywrightAmazonSearchCollector();

export async function runCollectionForAll(
  store: Store,
  date = isoDate(),
  options: CollectionOptions = {}
): Promise<CollectJobResult[]> {
  const keywords = store.listKeywords({ status: "enabled" });
  const logs = await runLimitedConcurrency(keywords, keywordCollectionConcurrency(), async (keyword) => {
    if (options.ignoreCooldown !== true && collectionPausedForMs("keyword_collect", keyword.marketplace) > 0) {
      return null;
    }
    return runCollectionForKeyword(store, keyword.id, date, options);
  });

  return logs.filter((log): log is CollectJobResult => log !== null);
}

export async function runCollectionForKeyword(
  store: Store,
  keywordId: number,
  date = isoDate(),
  options: CollectionOptions = {}
): Promise<CollectJobResult> {
  const keyword = store.getKeyword(keywordId);
  if (!keyword) {
    throw new Error(`Keyword ${keywordId} not found`);
  }

  const startTime = new Date().toISOString();
  const t0 = Date.now();
  const collector = options.collector ?? defaultCollector;
  const phaseStats: { value: CollectionPhaseStats | null } = { value: null };

  try {
    ensureCollectionActive(options);
    const pausedForMs = options.ignoreCooldown === true
      ? 0
      : collectionPausedForMs("keyword_collect", keyword.marketplace);
    if (pausedForMs > 0) {
      const pauseReason = `Collection paused for ${keyword.marketplace} after repeated blocks; retry in ${formatDuration(pausedForMs)}`;
      console.warn(`[${ts()}] [Pipeline] - Keyword "${keyword.keyword}" marketplace=${keyword.marketplace} paused: ${pauseReason}`);
      const log = insertTaskLogWithTelemetry(store, {
        orgId: keyword.orgId,
        taskType: "keyword_collect",
        keywordId: keyword.id,
        keyword: keyword.keyword,
        marketplace: keyword.marketplace,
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
      markKeywordCollected(store, keyword, "failed");
      return {
        ...log,
        retryable: true,
        retryAfterMs: pausedForMs,
        deferredByCooldown: true
      };
    }

    console.log(`[${ts()}] [Pipeline] Collecting keyword="${keyword.keyword}" marketplace=${keyword.marketplace} pages=${keyword.crawlPages}...`);
    const pages = await collector.collect(keyword, date, {
      signal: options.signal,
      forceRefresh: options.forceRefresh,
      deadlineAt: options.deadlineAt,
      onPhaseStats: (stats) => {
        phaseStats.value = stats;
      },
      // Detail pages that keep failing for one ASIN get a cooldown instead of a
      // fresh page load on every run.
      detailRetry: createDetailRetryHooks(store, { orgId: keyword.orgId, forceRefresh: options.forceRefresh })
    });
    ensureCollectionActive(options);
    const t1 = Date.now();
    console.log(`[${ts()}] [Pipeline] Crawl done in ${formatDuration(t1 - t0)} — ${pages.length} pages, processing snapshots...`);
    // Market-size evidence: the per-page results header ("1-16 of over 10,000 results").
    const serpSummaries: KeywordSerpSummary[] = pages.map((page) => ({
      keywordId: keyword.id,
      keyword: keyword.keyword,
      marketplace: keyword.marketplace,
      snapshotDate: date,
      pageNo: page.pageNo,
      resultStart: page.meta?.start ?? null,
      resultEnd: page.meta?.end ?? null,
      resultTotal: page.meta?.total ?? null,
      resultsPerPage: page.meta?.perPage ?? null,
      resultText: page.meta?.text ?? null
    }));
    // The collector stops early when the job budget runs out; keep the pages it
    // did collect and record the shortfall on the task log instead of failing.
    const expectedPages = Math.max(1, keyword.crawlPages);
    const partialNote =
      pages.length > 0 && pages.length < expectedPages
        ? `Partial collection: ${pages.length}/${expectedPages} pages (job time budget exhausted)`
        : null;
    if (partialNote) {
      console.warn(`[${ts()}] [Pipeline] Keyword "${keyword.keyword}" ${partialNote}`);
    }
    const allSnapshots = pages.flatMap((page) =>
      decorateSnapshotRanks({
        keywordId: keyword.id,
        keyword: keyword.keyword,
        marketplace: keyword.marketplace,
        snapshotDate: date,
        pageNo: page.pageNo,
        productsPerPage: 48,
        products: page.products
      })
    );

    // Deduplicate: same ASIN may appear across pages (organic + sponsored). Keep first occurrence (best rank).
    const seenAsins = new Set<string>();
    const collectedAt = new Date().toISOString();
    const dataSource = resolveCollectionDataSource(options.dataSource, options.collector !== undefined);
    const snapshots = allSnapshots
      .filter((snapshot) => {
        if (seenAsins.has(snapshot.asin)) return false;
        seenAsins.add(snapshot.asin);
        return true;
      })
      .map((snapshot) => ({
        ...snapshot,
        dataSource,
        lastSyncedAt: collectedAt,
        syncStatus: "success" as const
      }));

    if (snapshots.length === 0) {
      throw new Error(`No Amazon search cards collected for "${keyword.keyword}".`);
    }

    const previous = store.getPreviousSnapshots(keyword.id, date);
    // Search ranks and dropped products are comparable only within the same term and marketplace.
    const previousSearch = previous.filter((item) => item.keyword === keyword.keyword && item.marketplace === keyword.marketplace);
    const previousPriceByAsin = new Map(previousSearch.map((item) => [item.asin, item.currentPrice]));
    // The previous price is in history, so only a price below it can set a historical low.
    const historicalLowCandidates = snapshots.filter((item) => {
      const previousPrice = previousPriceByAsin.get(item.asin);
      return item.currentPrice !== null && previousPrice != null && item.currentPrice < previousPrice;
    }).map((item) => item.asin);
    const historyLowestPrices = historicalLowCandidates.length > 0
      ? store.getHistoryLowestPrices(historicalLowCandidates, keyword.orgId)
      : {};

    const analysis = analyzeDailyChanges({
      today: snapshots,
      yesterday: previousSearch,
      historyLowestPrices
    });

    // Competition mix for the report: today's ads/badges/coupons plus the 7-day
    // ads share so the report can state whether paid placement is growing.
    // Today's mix comes from the in-memory snapshot (the DB rows are written later in
    // the transaction), while the 7-day history comes from the stored snapshots.
    const todayCompetition = snapshots.length > 0
      ? {
        cardCount: snapshots.length,
        sponsoredCount: snapshots.filter((snapshot) => snapshot.isSponsored).length,
        badgeCount: snapshots.filter((snapshot) => Boolean(snapshot.cardBadge)).length,
        couponCount: snapshots.filter((snapshot) => Boolean(snapshot.couponText)).length
      }
      : null;
    const historyStart = shiftIsoDate(date, -7);
    const historyEnd = shiftIsoDate(date, -1);
    const historyCompetition = store.listKeywordCompetition(keyword.id, historyStart, historyEnd);
    const historyCards = historyCompetition.reduce((sum, point) => sum + point.cardCount, 0);
    const historySponsored = historyCompetition.reduce((sum, point) => sum + point.sponsoredCount, 0);
    const previousAdsShare = historyCards > 0 ? Math.round((historySponsored / historyCards) * 100) : null;
    const recentStart = shiftIsoDate(date, -2);
    const recentShares = todayCompetition
      ? [...historyCompetition.filter((point) => point.date >= recentStart)
        .map((point) => Math.round((point.sponsoredCount / Math.max(1, point.cardCount)) * 100)),
      Math.round((todayCompetition.sponsoredCount / Math.max(1, todayCompetition.cardCount)) * 100)]
      : [];
    const competition = todayCompetition
      ? { ...todayCompetition, previousAdsShare, recentShares, thresholdPoints: adsPressureThresholdPoints() }
      : null;

    const report = buildDailyReportMarkdown({
      competition,
      date,
      keyword: keyword.keyword,
      analysis,
      priceBand: summarizePriceBand(snapshots, 20)
    });

    const t2 = Date.now();
    console.log(`[${ts()}] [Pipeline] Analysis done in ${formatDuration(t2 - t1)} — ${snapshots.length} snapshots, storing...`);
    ensureCollectionActive(options);
    store.runInTransaction(() => {
      store.replaceKeywordSerpForDate(keyword.id, date, snapshots, serpSummaries);
      store.replaceBsrRankHistoryForDate({
        sourceType: "keyword_detail",
        sourceId: keyword.id,
        date,
        items: buildKeywordBsrRankHistory(keyword, snapshots)
      });
      store.replaceCompetitorActionInsights({
        sourceType: "keyword_detail",
        sourceId: keyword.id,
        date,
        items: buildCompetitorActionInsights({
          date,
          bsrChanges: store.listBsrRankChanges({ date, sourceType: "keyword_detail", sourceId: keyword.id })
        })
      });
      store.deleteDailyChangesForKeywordDate(keyword.keyword, date, keyword.orgId);
      store.insertDailyChanges(analysis.changes, keyword.orgId);
      store.replaceAlertsForKeywordDate(keyword.keyword, date, analysis.alerts, keyword.orgId);
      store.upsertCompetitorsFromSnapshots(snapshots, keyword.orgId);
      generateKeywordSnapshotDiffEvents(store, keyword, date, snapshots, previous, competition);
      const vocSection = buildDailyReportVocSection(store, {
      orgId: keyword.orgId,
      asins: snapshots.slice(0, 30).map((snapshot) => snapshot.asin),
      date
    });
    store.saveDailyReport(date, keyword.keyword, vocSection ? `${report}\n${vocSection}` : report, keyword.orgId);
    }, () => ensureCollectionActive(options));

    ensureCollectionActive(options);
    const totalMs = Date.now() - t0;
    console.log(`[${ts()}] [Pipeline] ✓ Keyword "${keyword.keyword}" stored in ${formatDuration(Date.now() - t2)}. Total: ${formatDuration(totalMs)}`);

    const log = insertTaskLogWithTelemetry(store, {
      orgId: keyword.orgId,
      taskType: "keyword_collect",
      keywordId: keyword.id,
      keyword: keyword.keyword,
      marketplace: keyword.marketplace,
      status: "success",
      startTime,
      endTime: new Date().toISOString(),
      pageCount: pages.length,
      successCount: snapshots.length,
      failCount: 0,
      errorMessage: partialNote,
      retryCount: 0,
      listMs: phaseStats.value?.listMs ?? null,
      detailMs: phaseStats.value?.detailMs ?? null,
      cardCount: phaseStats.value?.cardCount ?? null,
      detailCount: phaseStats.value?.detailCount ?? null,
      detailBreakerTripped: phaseStats.value?.detailBreakerTripped ?? null,
      zipVerified: phaseStats.value?.zipVerified ?? null
    });
    ensureCollectionActive(options);
    recordCollectionSucceeded("keyword_collect", keyword.marketplace);
    markKeywordCollected(store, keyword, "success");
    return log;
  } catch (error) {
    // Don't log aborted jobs as failures — the worker handles that
    const abortError = abortErrorIfSignaled(options.signal);
    if (abortError) throw abortError;
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    const totalMs = Date.now() - t0;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${ts()}] [Pipeline] ✗ Keyword "${keyword.keyword}" FAILED after ${formatDuration(totalMs)}: ${message}`);

    const classified = classifyCollectionError(error);
    let retryable = classified.retryable;
    let retryAfterMs = classified.retryAfterMs;
    if (classified.category === "blocked" || classified.category === "throttled") {
      retryable = true;
      retryAfterMs = recordCollectionBlocked("keyword_collect", keyword.marketplace, {
        retryAfterMs: classified.retryAfterMs
      });
    } else if (classified.category === "proxy_exhausted") {
      retryable = true;
      retryAfterMs = Math.max(proxyCooldownMs(), retryAfterMs ?? 0);
    } else if (classified.category === "redirect") {
      retryable = hasConfiguredProxy();
      retryAfterMs = retryable ? retryAfterMs : undefined;
    } else if (classified.category === "unknown" && /No Amazon search cards collected/i.test(message)) {
      retryable = true;
    }
    const normalizedRetryAfterMs =
      retryable && retryAfterMs !== undefined && Number.isFinite(retryAfterMs)
        ? Math.max(0, retryAfterMs)
        : undefined;

    const log = insertTaskLogWithTelemetry(store, {
      orgId: keyword.orgId,
      taskType: "keyword_collect",
      keywordId: keyword.id,
      keyword: keyword.keyword,
      marketplace: keyword.marketplace,
      status: "failed",
      startTime,
      endTime: new Date().toISOString(),
      pageCount: keyword.crawlPages,
      successCount: 0,
      failCount: 1,
      errorMessage: message,
      retryCount: 0,
      listMs: phaseStats.value?.listMs ?? null,
      detailMs: phaseStats.value?.detailMs ?? null,
      cardCount: phaseStats.value?.cardCount ?? null,
      detailCount: phaseStats.value?.detailCount ?? null,
      errorCategory: classified.category,
      httpStatus: classified.httpStatus ?? null,
      detailBreakerTripped: phaseStats.value?.detailBreakerTripped ?? null,
      zipVerified: phaseStats.value?.zipVerified ?? null
    });
    markKeywordCollected(store, keyword, "failed");
    return {
      ...log,
      retryable,
      ...(normalizedRetryAfterMs === undefined ? {} : { retryAfterMs: normalizedRetryAfterMs })
    };
  }
}

function hasConfiguredProxy(): boolean {
  const diagnostics = ProxyPool.getInstance().getDiagnostics();
  return diagnostics.configuredStaticProxies > 0 || diagnostics.dynamicApiConfigured;
}

function markKeywordCollected(store: Store, keyword: KeywordMonitor, status: "success" | "failed"): void {
  store.markKeywordCollection(keyword.id, status);
}

function ensureCollectionActive(options: CollectionOptions): void {
  throwIfAborted(options.signal);
  options.ensureActive?.();
}

function buildKeywordBsrRankHistory(keyword: KeywordMonitor, snapshots: SerpSnapshot[]): BsrRankHistory[] {
  return snapshots.flatMap((snapshot) => {
    const specific = selectSpecificBestsellerRank(snapshot.bestsellerRanks);
    const parentRank = snapshot.bestsellerRanks[0]?.rank ?? null;
    return snapshot.bestsellerRanks.map((rank) => ({
      snapshotDate: snapshot.snapshotDate,
      sourceType: "keyword_detail",
      sourceId: keyword.id,
      sourceName: keyword.keyword,
      marketplace: snapshot.marketplace,
      asin: snapshot.asin,
      title: snapshot.title,
      brand: snapshot.brand,
      category: rank.category,
      rank: rank.rank,
      rankUrl: rank.url,
      productUrl: snapshot.productUrl,
      currentPrice: snapshot.currentPrice,
      parentRank,
      isSpecificRank: specific?.category === rank.category && specific.rank === rank.rank
    }));
  });
}

function keywordCollectionConcurrency(): number {
  return intEnv("AMAZON_COLLECT_KEYWORD_CONCURRENCY", 2, 1, 10);
}

function shiftIsoDate(value: string, days: number): string {
  return new Date(new Date(`${value}T00:00:00.000Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

export { isoDate };
