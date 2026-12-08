import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CategoryMonitor, CollectJob, KeywordMonitor, OwnedProductListItem } from "@amazon-monitor/shared";
import type { CollectorTaskLog as CollectTaskLog } from "../api-types";
import {
  collectorDetailShareWarning,
  collectorErrorCategoryLabel,
  collectorErrorCategoryTone,
  collectorLogPhaseTitle,
  collectorLogTargetLabel,
  collectorMaxQueueRetries,
  collectorPacerLabel,
  collectorPageCountText,
  collectorTargetLabel,
  collectorTrendSummary,
  collectorTypeLabel,
  collectErrorCategoryBreakdown,
  collectFailureRateLabel,
  collectMarketplaceBreakdown,
  isCompetitorVocLog,
  keywordSerpCoverageSummary,
  qualityGapStreaks,
  collectorHealthAdvice,
  queueRetryBackoffSummary,
  queueSummaryDetail,
  collectorLimitGroupLabel,
  collectorLimitKeyLabel,
  formatCollectorLimitValue,
  throughputDetail,
  throughputMarketplaceDetail,
  keywordSerpCoverageDetail,
  collectorHealthScore,
  collectFailureTrendLabel,
  matchCollectorLog,
  reviewCriticalPassSummary,
  reviewPassMixSummary,
  reviewCriticalPassTotals,
  reviewVocEvidence,
  reviewVocRetryText,
  reviewVocRetryable,
  type CollectorCatalog
} from "./collector-display";

const catalog: CollectorCatalog = {
  keywords: [{ id: 11, keyword: "ice maker", marketplace: "amazon.com" } as KeywordMonitor],
  categories: [{ id: 8, name: "Ice Makers", marketplace: "amazon.com" } as CategoryMonitor],
  products: [{ id: 3, sku: "SKU-3", asin: "B00TESTASIN", marketplace: "amazon.com" } as OwnedProductListItem]
};

function job(overrides: Partial<CollectJob> = {}): CollectJob {
  return {
    id: 9,
    orgId: 1,
    taskType: "review_voc",
    targetId: 3,
    date: "2026-11-19",
    forceRefresh: true,
    status: "failed",
    createdAt: "2026-11-19T01:00:00.000Z",
    startedAt: "2026-11-19T01:00:01.000Z",
    completedAt: "2026-11-19T01:00:09.000Z",
    errorMessage: "Amazon blocked review collection",
    retryCount: 3,
    nextAttemptAt: null,
    ...overrides
  };
}

function log(overrides: Partial<CollectTaskLog> = {}): CollectTaskLog {
  return {
    id: 4,
    orgId: 1,
    taskType: "review_voc_collect",
    keywordId: null,
    keyword: "SKU-3",
    marketplace: "amazon.com",
    status: "failed",
    startTime: "2026-11-19T01:00:01.200Z",
    endTime: "2026-11-19T01:00:09.000Z",
    pageCount: 2,
    successCount: 0,
    failCount: 1,
    errorMessage: "Amazon blocked review collection",
    retryCount: 0,
    createdAt: "2026-11-19T01:00:09.000Z",
    ...overrides
  };
}

describe("review voc collector evidence", () => {
  it("shows the product, visited pages, duration, failure and retryability", () => {
    const evidence = reviewVocEvidence(job(), catalog, matchCollectorLog(job(), [log()], catalog), Date.parse("2026-11-19T01:00:09.000Z"));

    expect(evidence.target).toEqual({
      label: "SKU SKU-3",
      detail: "ASIN B00TESTASIN · amazon.com · 商品 #3"
    });
    expect(evidence.pages).toBe("2 页");
    expect(evidence.duration).toBe("8 秒");
    expect(evidence.failure).toBe("Amazon blocked review collection");
    expect(evidence.retry).toBe("可重试");
    expect(evidence.retryable).toBe(true);
  });

  it("does not borrow another product's page count", () => {
    const other = log({ id: 5, keyword: "SKU-9", pageCount: 6, startTime: "2026-11-19T01:00:01.100Z" });

    expect(matchCollectorLog(job(), [other], catalog)).toBeNull();
    expect(reviewVocEvidence(job(), catalog, null).pages).toBe("尚无页数");
  });

  it("marks a missing ASIN as not retryable and a waiting retry as pending", () => {
    expect(reviewVocRetryable(job({
      errorMessage: "Product SKU-3 has no ASIN; review collection is impossible",
      retryCount: 1
    }))).toBe(false);
    expect(reviewVocRetryable(job({
      status: "pending",
      completedAt: null,
      errorMessage: "temporary error page",
      retryCount: 1,
      nextAttemptAt: "2026-11-19T01:05:00.000Z"
    }))).toBe(true);
    expect(reviewVocRetryable(job({ status: "completed", errorMessage: null, retryCount: 0 }))).toBeNull();
    expect(reviewVocRetryable(job({ errorMessage: "Review page not found", retryCount: 1 }))).toBe(true);
  });
});

describe("collectorTrendSummary", () => {
  it("averages the measured days and ignores unmeasured ones", () => {
    const summary = collectorTrendSummary([
      { date: "2026-12-01", jobCount: 2, avgListMs: 1_200, avgDetailMs: 20_000 },
      { date: "2026-12-02", jobCount: 2, avgListMs: 1_600, avgDetailMs: 24_000 },
      { date: "2026-12-03", jobCount: 1, avgListMs: null, avgDetailMs: null }
    ]);
    expect(summary?.label).toBe("近 3 天 · 5 次任务 · 平均列表 1.4 秒 / 详情 22.0 秒");
    expect(summary?.title).toContain("2026-12-01: 2 次");
  });

  it("returns null when nothing was measured", () => {
    expect(collectorTrendSummary([])).toBeNull();
    expect(collectorTrendSummary([{ date: "2026-12-01", jobCount: 1, avgListMs: null, avgDetailMs: null }])).toBeNull();
  });
});

describe("collectorDetailShareWarning", () => {
  const point = (date: string, listMs: number | null, detailMs: number | null) => ({
    date,
    jobCount: 1,
    avgListMs: listMs,
    avgDetailMs: detailMs
  });

  it("warns when the last three measured days are dominated by detail pages", () => {
    expect(
      collectorDetailShareWarning([
        point("2026-12-01", 1_000, 20_000),
        point("2026-12-02", 1_200, 21_000),
        point("2026-12-03", 1_100, 22_000)
      ])
    ).toBe("连续 3 天详情页耗时占比 >80%（最近 95%），建议优先优化详情采集");
  });

  it("stays quiet with fewer than three days, a low share, or mixed shares", () => {
    expect(collectorDetailShareWarning([point("2026-12-01", 1_000, 20_000)])).toBeNull();
    expect(
      collectorDetailShareWarning([
        point("2026-12-01", 10_000, 10_000),
        point("2026-12-02", 10_000, 10_000),
        point("2026-12-03", 10_000, 10_000)
      ])
    ).toBeNull();
    expect(
      collectorDetailShareWarning([
        point("2026-12-01", 1_000, 20_000),
        point("2026-12-02", 20_000, 1_000),
        point("2026-12-03", 1_000, 20_000)
      ])
    ).toBeNull();
  });
});

describe("reviewCriticalPassSummary", () => {
  it("summarises trigger rate and recovered samples", () => {
    const summary = reviewCriticalPassSummary([
      { jobCount: 3, criticalJobCount: 2, criticalReviewCount: 8 },
      { jobCount: 1, criticalJobCount: 0, criticalReviewCount: 0 }
    ]);
    expect(summary?.label).toBe("Review 采集 4 次 · 差评补采 2 次（50%）");
    expect(summary?.title).toContain("补回 8 条差评样本");
  });

  it("returns nothing without any review jobs", () => {
    expect(reviewCriticalPassSummary([])).toBeNull();
    expect(reviewCriticalPassSummary([{ jobCount: 0, criticalJobCount: 0, criticalReviewCount: 0 }])).toBeNull();
  });
});

describe("reviewCriticalPassTotals", () => {
  it("sums jobs and computes the trigger rate", () => {
    expect(reviewCriticalPassTotals([
      { jobCount: 2, criticalJobCount: 1, criticalReviewCount: 3 },
      { jobCount: 2, criticalJobCount: 2, criticalReviewCount: 5 }
    ])).toEqual({ jobs: 4, criticalJobs: 3, criticalReviews: 8, rate: 75 });
  });

  it("returns null without jobs", () => {
    expect(reviewCriticalPassTotals([])).toBeNull();
  });
});

describe("collectorTypeLabel", () => {
  it("maps log task types to readable labels", () => {
    expect(collectorTypeLabel("keyword_collect")).toBe("关键词");
    expect(collectorTypeLabel("category_collect")).toBe("类目榜单");
    expect(collectorTypeLabel("unknown_task")).toBe("unknown_task");
  });
});

describe("collectFailureTrendLabel", () => {
  it("renders the per-day failure counts and peak day", () => {
    const trend = collectFailureTrendLabel([
      { date: "2026-11-30", failedJobs: 0 },
      { date: "2026-12-01", failedJobs: 3 },
      { date: "2026-12-02", failedJobs: 1 }
    ]);
    expect(trend?.label).toBe("失败趋势 0 · 3 · 1");
    expect(trend?.title).toContain("峰值 3（12-01）");
  });

  it("handles a quiet week and empty data", () => {
    expect(collectFailureTrendLabel([{ date: "2026-12-02", failedJobs: 0 }])?.title).toContain("近 7 天没有失败");
    expect(collectFailureTrendLabel([])).toBeNull();
  });
});

describe("collectFailureRateLabel", () => {
  it("sums failures across task types", () => {
    const rate = collectFailureRateLabel([
      { totalJobs: 5, failedJobs: 4 },
      { totalJobs: 1, failedJobs: 1 }
    ]);
    expect(rate?.label).toBe("失败率 5/6（83%）");
    expect(rate?.title).toBe("4/5 · 1/1");
  });

  it("returns null without jobs", () => {
    expect(collectFailureRateLabel([])).toBeNull();
  });
});

describe("collectorHealthScore", () => {
  it("stays healthy for a clean week", () => {
    expect(collectorHealthScore({
      failureRate: 0,
      criticalTriggerRate: 10,
      coolingAsinCount: 0,
      detailShareWarning: null
    })).toEqual({ score: 100, tone: "healthy", breakdown: [] });
  });

  it("subtracts for failures, cooling pages and report bias", () => {
    const result = collectorHealthScore({
      failureRate: 30,
      criticalTriggerRate: 80,
      coolingAsinCount: 2,
      detailShareWarning: "近 3 天详情页耗时占比超过 80%"
    });
    expect(result.score).toBe(50);
    expect(result.tone).toBe("danger");
    expect(result.breakdown).toHaveLength(4);
  });

  it("never goes below zero and reports danger", () => {
    const result = collectorHealthScore({
      failureRate: 90,
      criticalTriggerRate: 100,
      coolingAsinCount: 20,
      detailShareWarning: "x"
    });
    expect(result.score).toBe(25);
    expect(result.tone).toBe("danger");
  });
});

describe("reviewPassMixSummary", () => {
  it("splits critical and helpful passes", () => {
    const mix = reviewPassMixSummary([
      { criticalJobCount: 3, helpfulJobCount: 1 },
      { criticalJobCount: 0, helpfulJobCount: 2 }
    ]);
    expect(mix?.label).toBe("补采构成：差评 3 次 · 有用 3 次");
    expect(mix?.title).toContain("critical 页");
  });

  it("returns nothing without any pass", () => {
    expect(reviewPassMixSummary([])).toBeNull();
    expect(reviewPassMixSummary([{ criticalJobCount: 0, helpfulJobCount: 0 }])).toBeNull();
  });
});

describe("collectorHealthScore with browser reuse", () => {
  it("penalises a low browser reuse rate", () => {
    const result = collectorHealthScore({
      failureRate: 0,
      criticalTriggerRate: 0,
      coolingAsinCount: 0,
      detailShareWarning: null,
      browserReuseRate: 20
    });
    expect(result.score).toBe(95);
    expect(result.breakdown).toContain("浏览器复用率 20%（-5）");
  });

  it("ignores a healthy reuse rate", () => {
    const result = collectorHealthScore({
      failureRate: 0,
      criticalTriggerRate: 0,
      coolingAsinCount: 0,
      detailShareWarning: null,
      browserReuseRate: 80
    });
    expect(result).toEqual({ score: 100, tone: "healthy", breakdown: [] });
  });
});

describe("collectorHealthScore with BSR quality", () => {
  const base = {
    failureRate: 0,
    criticalTriggerRate: 0,
    coolingAsinCount: 0,
    detailShareWarning: null
  };

  it("penalises partial-heavy category collection", () => {
    expect(collectorHealthScore({ ...base, bsrQualityOkRate: 40 }).score).toBe(80);
    expect(collectorHealthScore({ ...base, bsrQualityOkRate: 40 }).breakdown).toContain(
      "类目采集质量 ok 率 40%（-20）"
    );
    expect(collectorHealthScore({ ...base, bsrQualityOkRate: 70 }).score).toBe(90);
    expect(collectorHealthScore({ ...base, bsrQualityOkRate: 95 }).score).toBe(100);
  });
});

describe("qualityGapStreaks", () => {
  const row = (category: string, snapshotDate: string, issue: string | null = "Missing ranks") => ({
    category,
    sourceName: category,
    snapshotDate,
    issue
  });

  it("counts consecutive days per category and ignores gaps in the middle", () => {
    const streaks = qualityGapStreaks([
      row("Ice Makers", "2026-12-03"),
      row("Ice Makers", "2026-12-02"),
      row("Ice Makers", "2026-11-30"),
      row("Blenders", "2026-12-03")
    ]);

    expect(streaks[0]).toMatchObject({ category: "Ice Makers", days: 2, latestDate: "2026-12-03" });
    expect(streaks[1]).toMatchObject({ category: "Blenders", days: 1 });
  });

  it("deduplicates repeated rows for the same day and handles empty input", () => {
    expect(qualityGapStreaks([row("Ice Makers", "2026-12-03"), row("Ice Makers", "2026-12-03")])[0].days).toBe(1);
    expect(qualityGapStreaks([])).toEqual([]);
  });
});

describe("collectorHealthScore with keyword partial rate", () => {
  const base = {
    failureRate: 0,
    criticalTriggerRate: 0,
    coolingAsinCount: 0,
    detailShareWarning: null
  };

  it("penalises jobs that keep stopping before the page plan", () => {
    expect(collectorHealthScore({ ...base, keywordPartialRate: 30 }).score).toBe(90);
    expect(collectorHealthScore({ ...base, keywordPartialRate: 60 }).score).toBe(80);
    expect(collectorHealthScore({ ...base, keywordPartialRate: 10 }).score).toBe(100);
    expect(collectorHealthScore({ ...base, keywordPartialRate: 60 }).breakdown).toContain(
      "关键词 partial 率 60%（-20）"
    );
  });
});

describe("collectorHealthAdvice", () => {
  it("prioritises failures over everything else", () => {
    const advice = collectorHealthAdvice(["失败率 30%（-24）", "类目采集质量 ok 率 40%（-20）"]);
    expect(advice?.label).toBe("先查失败原因");
  });

  it("suggests the matching fix for each deduction", () => {
    expect(collectorHealthAdvice(["关键词 partial 率 60%（-20）"])?.label).toBe("调整关键词时间预算");
    expect(collectorHealthAdvice(["类目采集质量 ok 率 40%（-20）"])?.label).toBe("检查类目采集缺口");
    expect(collectorHealthAdvice(["2 个详情页冷却中（-6）"])?.label).toBe("处理冷却中的详情页");
    expect(collectorHealthAdvice(["详情缓存命中率 5%（-5）"])?.label).toBe("检查详情缓存命中");
  });

  it("returns null for a clean score", () => {
    expect(collectorHealthAdvice([])).toBeNull();
  });
});

describe("collectorHealthScore with detail cache hit rate", () => {
  const base = {
    failureRate: 0,
    criticalTriggerRate: 0,
    coolingAsinCount: 0,
    detailShareWarning: null
  };

  it("flags a cache that almost never hits", () => {
    expect(collectorHealthScore({ ...base, detailCacheHitRate: 5 }).score).toBe(95);
    expect(collectorHealthScore({ ...base, detailCacheHitRate: 5 }).breakdown).toContain(
      "详情缓存命中率 5%（-5）"
    );
    expect(collectorHealthScore({ ...base, detailCacheHitRate: 40 }).score).toBe(100);
  });
});

describe("collector queue and throughput details", () => {
  it("formats per-task-type queue rows including the oldest wait", () => {
    expect(queueSummaryDetail({
      rows: [
        { taskType: "keyword", pending: 2, processing: 1, failed: 0, oldestPendingMinutes: 12 },
        { taskType: "category", pending: 0, processing: 0, failed: 1, oldestPendingMinutes: null }
      ]
    })).toBe("keyword：pending 2 / processing 1 / failed 0，最久等待 12 分钟；category：pending 0 / processing 0 / failed 1");
    expect(queueSummaryDetail(null)).toBeUndefined();
  });

  it("groups throughput by day, newest first, and averages durations", () => {
    expect(throughputDetail({
      rows: [
        { date: "2026-12-01", taskType: "keyword_collect", jobs: 2, failures: 1, avgDurationSeconds: 4 },
        { date: "2026-12-01", taskType: "category_collect", jobs: 1, failures: 0, avgDurationSeconds: 8 },
        { date: "2026-12-02", taskType: "keyword_collect", jobs: 3, failures: 0, avgDurationSeconds: null }
      ]
    })).toBe("2026-12-02：3 次 / 失败 0；2026-12-01：3 次 / 失败 1 · 平均 6 秒");
    expect(throughputDetail({ rows: [] })).toBeUndefined();
  });
});

describe("collector limit labels", () => {
  it("formats numbers, booleans and viewport objects", () => {
    expect(formatCollectorLimitValue(16)).toBe("16");
    expect(formatCollectorLimitValue(true)).toBe("是");
    expect(formatCollectorLimitValue("domcontentloaded")).toBe("domcontentloaded");
    expect(formatCollectorLimitValue({ width: 1440, height: 900 })).toBe("1440×900");
  });

  it("falls back to the raw key when unmapped", () => {
    expect(collectorLimitKeyLabel("cacheMaxItems")).toBe("缓存上限");
    expect(collectorLimitKeyLabel("newKnob")).toBe("newKnob");
    expect(collectorLimitGroupLabel("search")).toBe("SERP 采集");
    expect(collectorLimitGroupLabel("worker")).toBe("Worker 队列");
    expect(collectorLimitGroupLabel("budgets")).toBe("时间预算");
    expect(collectorLimitGroupLabel("future")).toBe("future");
  });
});

describe("throughputMarketplaceDetail", () => {
  it("splits totals by marketplace when more than one site is involved", () => {
    expect(throughputMarketplaceDetail({
      rows: [
        { marketplace: "amazon.com", jobs: 3, failures: 0 },
        { marketplace: "amazon.co.uk", jobs: 1, failures: 1 }
      ]
    })).toBe("amazon.com：3 次 / 失败 0；amazon.co.uk：1 次 / 失败 1");
  });

  it("prefers the server-provided byMarketplace totals", () => {
    expect(
      throughputMarketplaceDetail({
        rows: [],
        byMarketplace: [
          { marketplace: "amazon.com", jobs: 5, failures: 1 },
          { marketplace: "amazon.de", jobs: 2, failures: 0 }
        ]
      })
    ).toBe("amazon.com：5 次 / 失败 1；amazon.de：2 次 / 失败 0");
  });

  it("stays silent for a single marketplace or no rows", () => {
    expect(throughputMarketplaceDetail({ rows: [{ marketplace: "amazon.com", jobs: 3, failures: 0 }] })).toBeUndefined();
    expect(throughputMarketplaceDetail({ rows: [] })).toBeUndefined();
  });
});

describe("collectorHealthScore with queue wait", () => {
  const base = {
    failureRate: 0,
    criticalTriggerRate: 0,
    coolingAsinCount: 0,
    detailShareWarning: null
  };

  it("penalises a queue whose oldest job waits over an hour", () => {
    expect(collectorHealthScore({ ...base, queueOldestMinutes: 90 }).score).toBe(95);
    expect(collectorHealthScore({ ...base, queueOldestMinutes: 90 }).breakdown).toContain(
      "队列最久等待 90 分钟（-5）"
    );
    expect(collectorHealthScore({ ...base, queueOldestMinutes: 10 }).score).toBe(100);
    expect(collectorHealthAdvice(["队列最久等待 90 分钟（-5）"])?.label).toBe("检查队列等待");
  });
});

describe("keywordSerpCoverageDetail", () => {
  it("lists up to three low-coverage keywords with their rate and date", () => {
    expect(
      keywordSerpCoverageDetail({
        lowCoverage: [
          { keyword: "ice maker", date: "2026-12-03", coverageRate: 50 },
          { keyword: "nugget ice maker", date: "2026-12-02", coverageRate: 62 },
          { keyword: "blender", date: "2026-12-01", coverageRate: 68 },
          { keyword: "grill", date: "2026-12-01", coverageRate: 70 }
        ]
      })
    ).toBe("低渲染：ice maker 50%（2026-12-03） · nugget ice maker 62%（2026-12-02） · blender 68%（2026-12-01） 等 4 条");
  });

  it("returns undefined when every keyword renders fully", () => {
    expect(keywordSerpCoverageDetail({ lowCoverage: [] })).toBeUndefined();
    expect(keywordSerpCoverageDetail(null)).toBeUndefined();
  });
});

describe("competitor_voc_collect and task log display helpers", () => {
  it("labels competitor_voc_collect and formats review vs competitor targets cleanly", () => {
    expect(collectorTypeLabel("competitor_voc_collect")).toBe("竞品评论");
    expect(isCompetitorVocLog({ taskType: "competitor_voc_collect" })).toBe(true);
    expect(isCompetitorVocLog({ taskType: "review_voc_collect" })).toBe(false);
    expect(collectorLogTargetLabel({ taskType: "review_voc_collect", keyword: "SKU-3" })).toBe("SKU SKU-3");
    expect(collectorLogTargetLabel({ taskType: "review_voc_collect", keyword: "SKU 3" })).toBe("SKU 3");
    expect(collectorLogTargetLabel({ taskType: "competitor_voc_collect", keyword: "B00COMP123" })).toBe("ASIN B00COMP123");
    expect(collectorLogTargetLabel({ taskType: "competitor_voc_collect", keyword: "ASIN B00COMP123" })).toBe("ASIN B00COMP123");
    expect(collectorTargetLabel(
      { taskType: "competitor_voc", targetId: 42 },
      catalog,
      log({ taskType: "competitor_voc_collect", keyword: "ASIN B00COMP123", marketplace: "amazon.de" })
    )).toEqual({
      label: "ASIN B00COMP123",
      detail: "amazon.de · 竞品 #42"
    });
    expect(collectorTargetLabel({ taskType: "competitor_voc", targetId: 42 }, catalog, null)).toEqual({
      label: "竞品 #42",
      detail: "竞品 #42"
    });
    expect(collectorPageCountText({ taskType: "competitor_voc_collect", pageCount: 0 })).toBe("0 页");
  });

  it("includes topStar and anti-block telemetry in collectorLogPhaseTitle", () => {
    const title = collectorLogPhaseTitle(log({
      listMs: 900,
      detailMs: 12_500,
      cardCount: 48,
      detailCount: 15,
      criticalPageCount: 1,
      criticalReviewCount: 10,
      helpfulPageCount: 1,
      helpfulReviewCount: 8,
      topStarPageCount: 2,
      topStarReviewCount: 18,
      httpStatus: 429,
      detailBreakerTripped: true,
      zipVerified: false,
      proxyUsed: "proxy-1.local:8080"
    }));
    expect(title).toContain("列表 900ms");
    expect(title).toContain("详情 12.5 秒");
    expect(title).toContain("五星补采 2 页 / 18 条");
    expect(title).toContain("HTTP 429");
    expect(title).toContain("触发详情熔断");
    expect(title).toContain("配送邮编未校验");
    expect(title).toContain("代理 proxy-1.local:8080");
    expect(collectorLogPhaseTitle(log())).toBeUndefined();
  });
});

describe("error categories, pacers, and dynamic maxRetries", () => {
  it("maps error categories to Chinese labels and tones with safe fallback", () => {
    expect(collectorErrorCategoryLabel("blocked")).toBe("风控封锁");
    expect(collectorErrorCategoryTone("blocked")).toBe("danger");
    expect(collectorErrorCategoryLabel("throttled")).toBe("限流降速");
    expect(collectorErrorCategoryTone("throttled")).toBe("warning");
    expect(collectorErrorCategoryLabel("proxy_exhausted")).toBe("代理耗尽");
    expect(collectorErrorCategoryTone("proxy_exhausted")).toBe("danger");
    expect(collectorErrorCategoryLabel("not_found")).toBe("目标缺失");
    expect(collectorErrorCategoryTone("not_found")).toBe("neutral");
    expect(collectorErrorCategoryLabel("transient")).toBe("临时异常");
    expect(collectorErrorCategoryTone("transient")).toBe("warning");
    expect(collectorErrorCategoryLabel("cooldown")).toBe("熔断冷却");
    expect(collectorErrorCategoryTone("cooldown")).toBe("info");
    expect(collectorErrorCategoryLabel("custom_err")).toBe("custom_err");
    expect(collectorErrorCategoryLabel(null)).toBe("-");
    expect(collectorPacerLabel("search")).toBe("搜索限速");
    expect(collectorPacerLabel("custom_lane")).toBe("custom_lane");
  });

  it("computes retryability using configured limits.worker.maxRetries across task types", () => {
    expect(collectorMaxQueueRetries(null)).toBe(3);
    expect(collectorMaxQueueRetries({ worker: { maxRetries: 5 } })).toBe(5);
    expect(collectorMaxQueueRetries({ worker: { maxRetries: 0 } })).toBe(0);

    const pendingKeyword = job({
      taskType: "keyword",
      status: "pending",
      completedAt: null,
      errorMessage: "Amazon blocked search collection",
      retryCount: 3,
      nextAttemptAt: "2026-11-19T02:00:00.000Z"
    });
    expect(reviewVocRetryable(pendingKeyword, 3)).toBe(false);
    expect(reviewVocRetryText(pendingKeyword, 3)).toBe("不再重试");
    expect(reviewVocRetryable(pendingKeyword, 5)).toBe(true);
    expect(reviewVocRetryText(pendingKeyword, 5)).toBe("将重试（3/5）");

    expect(reviewVocRetryable(job({
      taskType: "category",
      status: "failed",
      errorMessage: "MarketplaceRedirectError: redirected",
      retryCount: 1
    }), 5)).toBe(false);
    expect(reviewVocRetryable(job({
      taskType: "keyword",
      status: "failed",
      errorMessage: "Amazon blocked search collection",
      retryCount: 5
    }), 5)).toBe(true);
  });
});

describe("queue backoff, SERP coverage summary, and failure breakdowns", () => {
  it("surfaces retryBackoffCount and nextRetryAt in queueSummaryDetail and aggregates totals", () => {
    const detail = queueSummaryDetail({
      rows: [
        {
          taskType: "keyword",
          pending: 3,
          processing: 1,
          failed: 0,
          oldestPendingMinutes: 8,
          retryBackoffCount: 2,
          nextRetryAt: "2026-12-07T12:15:00.000Z"
        }
      ]
    });
    expect(detail).toContain("重试等待 2（下次 2026-12-07T12:15:00.000Z）");

    expect(queueRetryBackoffSummary({
      rows: [
        { taskType: "keyword", pending: 2, processing: 0, failed: 0, oldestPendingMinutes: 1, oldestPendingAt: null, retryBackoffCount: 1, nextRetryAt: "2026-12-07T12:20:00.000Z" },
        { taskType: "category", pending: 1, processing: 0, failed: 0, oldestPendingMinutes: 1, oldestPendingAt: null, retryBackoffCount: 2, nextRetryAt: "2026-12-07T12:10:00.000Z" }
      ]
    })).toEqual({
      count: 3,
      nextRetryAt: "2026-12-07T12:10:00.000Z"
    });
  });

  it("summarizes SERP coverage, error categories, marketplaces, and new limit keys", () => {
    expect(keywordSerpCoverageSummary({
      rows: [
        { keyword: "ice maker", marketplace: "amazon.com", date: "2026-12-07", cards: 24, pages: 1, coverageRate: 50 },
        { keyword: "blender", marketplace: "amazon.com", date: "2026-12-07", cards: 48, pages: 1, coverageRate: 100 }
      ],
      lowCoverage: [
        { keyword: "ice maker", marketplace: "amazon.com", date: "2026-12-07", cards: 24, pages: 1, coverageRate: 50 }
      ]
    })).toMatchObject({
      rowCount: 2,
      lowCount: 1,
      avgCoverageRate: 75,
      label: "SERP 渲染均值 75%（2 词日 · 低渲染 1）"
    });

    expect(collectErrorCategoryBreakdown({
      byType: [],
      topErrors: [],
      daily: [],
      byErrorCategory: { network: 2, blocked: 7, ignored: 0 }
    })).toEqual([
      { category: "blocked", label: "风控封锁", count: 7, tone: "danger" },
      { category: "network", label: "网络错误", count: 2, tone: "warning" }
    ]);

    expect(collectMarketplaceBreakdown(
      {
        byType: [],
        topErrors: [],
        daily: [],
        byMarketplace: [{ marketplace: "amazon.de", totalJobs: 10, failedJobs: 4, blockedJobs: 3 }]
      },
      { rows: [], byMarketplace: [{ marketplace: "amazon.com", jobs: 5, failures: 1 }] }
    )).toEqual([
      { marketplace: "amazon.de", totalJobs: 10, failedJobs: 4, blockedJobs: 3, failureRate: 40 }
    ]);

    expect(collectorLimitGroupLabel("proxy")).toBe("代理池");
    expect(collectorLimitKeyLabel("reviewBreakerThreshold")).toBe("Review 熔断阈值");
    expect(collectorLimitKeyLabel("collectBreakerThreshold")).toBe("采集熔断阈值");
    expect(collectorLimitKeyLabel("detailFailureLimit")).toBe("详情失败熔断阈值");
    expect(collectorLimitKeyLabel("marketplaceFidelityMode")).toBe("站点校验模式");
    expect(collectorLimitKeyLabel("proxyFailClosed")).toBe("代理失败阻断直连");
  });
});

describe("collector observability Vue panels wiring", () => {
  const collectorsComponentDir = fileURLToPath(new URL("../components/collectors/", import.meta.url));
  const readCollectorPanel = (fileName: string) => readFileSync(collectorsComponentDir + fileName, "utf8");

  it("DetailRetryCooldownPanel surfaces activeLeases, proxy health, breakers, and pacers", () => {
    const source = readCollectorPanel("DetailRetryCooldownPanel.vue");
    expect(source).toContain("browserPoolStats.activeLeases");
    expect(source).toContain("proxyStats.activeStaticProxies");
    expect(source).toContain("proxyStats.configuredStaticProxies");
    expect(source).toContain("proxyStats.coolingDownStaticProxies");
    expect(source).toContain("proxyStats.exhaustedEvents");
    expect(source).toContain("proxyStats.dynamicApiFailureCount");
    expect(source).toContain("proxyStats.directConnectionRequests");
    expect(source).toContain("proxyStats.lastExhaustedAt");
    expect(source).toContain("activeBreakers");
    expect(source).toContain("activePacers");
  });

  it("CollectorHealthPanel removes alert truncation and renders topErrors, byErrorCategory, byMarketplace, backoff, and SERP coverage visibly", () => {
    const source = readCollectorPanel("CollectorHealthPanel.vue");
    expect(source).not.toContain("alertItems.slice(0, 3)");
    expect(source).toContain("v-for=\"(alert, index) in alertItems\"");
    expect(source).toContain("serpCoverage");
    expect(source).toContain("queueBackoff");
    expect(source).toContain("errorCategoryEntries");
    expect(source).toContain("marketplaceBreakdown");
    expect(source).toContain("topErrorRows");
    expect(source).toContain("throughputMarketplaceItems");
  });

  it("CollectorJobsTable and CollectorTaskLogs wire maxRetries, competitor_voc_collect, topStar phase title, and error category badges", () => {
    const jobsSource = readCollectorPanel("CollectorJobsTable.vue");
    expect(jobsSource).toContain("collectorMaxQueueRetries(limits.value)");
    expect(jobsSource).toContain("collectorErrorCategoryLabel");
    expect(jobsSource).toContain("job.taskType === \"competitor_voc\"");
    expect(jobsSource).not.toContain("v-if=\"job.taskType === 'review_voc'\"");

    const logsSource = readCollectorPanel("CollectorTaskLogs.vue");
    expect(logsSource).toContain("collectorTypeLabel(log.taskType)");
    expect(logsSource).toContain("collectorLogPhaseTitle(log)");
    expect(logsSource).toContain("collectorLogTargetLabel(log)");
    expect(logsSource).toContain("collectorErrorCategoryLabel");
    expect(logsSource).toContain("collectorMaxQueueRetries(limits.value)");
  });
});
