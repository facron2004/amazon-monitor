import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";
import {
  extractCollectFailureDiagnostics,
  extractTaskLogTelemetry,
  insertTaskLogWithTelemetry
} from "./operational-store.js";

describe("OperationalStore telemetry and aggregations", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    store = createStore(db);
  });

  afterEach(() => {
    db.close();
  });

  it("persists and reads error_category, http_status, detail_breaker_tripped, and zip_verified on task logs", () => {
    const inserted = insertTaskLogWithTelemetry(store, {
      orgId: 1,
      taskType: "keyword_collect",
      keywordId: 10,
      keyword: "ice maker",
      marketplace: "amazon.com",
      status: "failed",
      startTime: new Date().toISOString(),
      endTime: new Date().toISOString(),
      pageCount: 1,
      successCount: 0,
      failCount: 1,
      errorMessage: "HTTP 429 throttled",
      retryCount: 0,
      errorCategory: "throttled",
      httpStatus: 429,
      detailBreakerTripped: true,
      zipVerified: false
    });

    expect(extractTaskLogTelemetry(inserted)).toEqual({
      errorCategory: "throttled",
      httpStatus: 429,
      detailBreakerTripped: true,
      zipVerified: false
    });

    const listed = store.listTaskLogs(10, 0, 1);
    expect(listed).toHaveLength(1);
    expect(extractTaskLogTelemetry(listed[0])).toEqual({
      errorCategory: "throttled",
      httpStatus: 429,
      detailBreakerTripped: true,
      zipVerified: false
    });
  });

  it("uses 48-per-page default SERP coverage baseline and overrides from summary results_per_page", () => {
    const today = new Date().toISOString().slice(0, 10);
    const kDefault = store.createKeyword({ keyword: "default baseline", marketplace: "amazon.com", status: "enabled" });
    const kSummary = store.createKeyword({ keyword: "summary baseline", marketplace: "amazon.com", status: "enabled" });

    const makeSnapshot = (keywordId: number, keyword: string, pageNo: number, pos: number) => ({
      keywordId,
      keyword,
      marketplace: "amazon.com",
      snapshotDate: today,
      pageNo,
      positionInPage: pos,
      absoluteRank: (pageNo - 1) * 48 + pos,
      organicRank: (pageNo - 1) * 48 + pos,
      sponsoredRank: null,
      asin: `B0OP${keywordId}${pageNo}${String(pos).padStart(2, "0")}`,
      title: "Product",
      brand: "Acme",
      imageUrl: "",
      productUrl: "https://www.amazon.com/dp/B0OP1",
      currentPrice: 50,
      originalPrice: null,
      couponText: null,
      couponValue: null,
      couponRate: null,
      finalEstimatedPrice: 50,
      currency: "$",
      rating: 4.5,
      reviewCount: 20,
      iceType: null,
      isSponsored: false,
      isPrime: true,
      dealBadge: null,
      deliveryText: null,
      bsrRank: null,
      bsrCategory: null,
      bsrText: null,
      bestsellerRanks: [],
      cardBadge: null,
      boughtInPastMonth: null,
      detailCollectedAt: null
    });

    store.insertSnapshots([
      ...Array.from({ length: 24 }, (_, idx) => makeSnapshot(kDefault.id, kDefault.keyword, 1, idx + 1)),
      ...Array.from({ length: 16 }, (_, idx) => makeSnapshot(kSummary.id, kSummary.keyword, 1, idx + 1))
    ] as never);

    store.replaceKeywordSerpForDate(
      kSummary.id,
      today,
      Array.from({ length: 16 }, (_, idx) => makeSnapshot(kSummary.id, kSummary.keyword, 1, idx + 1)) as never,
      [
        {
          keywordId: kSummary.id,
          keyword: kSummary.keyword,
          marketplace: kSummary.marketplace,
          snapshotDate: today,
          pageNo: 1,
          resultStart: 1,
          resultEnd: 16,
          resultTotal: 500,
          resultsPerPage: 16,
          resultText: "1-16 of 500 results"
        }
      ]
    );

    const rows = store.getKeywordSerpCoverage(7, 1);
    const defaultRow = rows.find((row) => row.keyword === "default baseline");
    const summaryRow = rows.find((row) => row.keyword === "summary baseline");
    expect(defaultRow).toMatchObject({ cards: 24, pages: 1, coverageRate: 50 });
    expect(summaryRow).toMatchObject({ cards: 16, pages: 1, coverageRate: 100 });
  });

  it("includes review_voc_collect and competitor_voc_collect in throughput and freshness", () => {
    const now = new Date().toISOString();
    for (const taskType of ["keyword_collect", "category_collect", "review_voc_collect", "competitor_voc_collect"]) {
      store.insertTaskLog({
        orgId: 1,
        taskType,
        keywordId: null,
        keyword: `target-${taskType}`,
        marketplace: "amazon.com",
        status: "success",
        startTime: now,
        endTime: now,
        pageCount: 1,
        successCount: 5,
        failCount: 0,
        errorMessage: null,
        retryCount: 0
      });
    }

    const throughput = store.getCollectionThroughput(7, 1);
    expect(throughput.map((row) => row.taskType).sort()).toEqual([
      "category_collect",
      "competitor_voc_collect",
      "keyword_collect",
      "review_voc_collect"
    ]);

    store.createManualCompetitor({ asin: "B0COMPFRESH1", marketplace: "amazon.com", title: "Comp", brand: "B" }, 1);
    const freshness = store.getCollectionFreshness(1);
    expect(freshness.map((row) => row.taskType)).toContain("competitor_voc");
  });

  it("excludes failed runs from getKeywordCoverageSummary denominator and aggregates failure categories/marketplaces", () => {
    const now = new Date().toISOString();
    insertTaskLogWithTelemetry(store, {
      orgId: 1,
      taskType: "keyword_collect",
      keywordId: 1,
      keyword: "alpha",
      marketplace: "amazon.com",
      status: "success",
      startTime: now,
      endTime: now,
      pageCount: 2,
      successCount: 20,
      failCount: 0,
      errorMessage: null,
      retryCount: 0
    });
    insertTaskLogWithTelemetry(store, {
      orgId: 1,
      taskType: "keyword_collect",
      keywordId: 2,
      keyword: "beta",
      marketplace: "amazon.com",
      status: "success",
      startTime: now,
      endTime: now,
      pageCount: 1,
      successCount: 10,
      failCount: 0,
      errorMessage: "Partial collection: 1/2 pages (job time budget exhausted)",
      retryCount: 0
    });
    insertTaskLogWithTelemetry(store, {
      orgId: 1,
      taskType: "keyword_collect",
      keywordId: 3,
      keyword: "gamma",
      marketplace: "amazon.com",
      status: "failed",
      startTime: now,
      endTime: now,
      pageCount: 0,
      successCount: 0,
      failCount: 1,
      errorMessage: "Amazon blocked search collection on page 1",
      retryCount: 0,
      errorCategory: "blocked",
      httpStatus: 403
    });
    insertTaskLogWithTelemetry(store, {
      orgId: 1,
      taskType: "category_collect",
      keywordId: null,
      keyword: "UK Cat",
      marketplace: "amazon.co.uk",
      status: "failed",
      startTime: now,
      endTime: now,
      pageCount: 0,
      successCount: 0,
      failCount: 1,
      errorMessage: "page.goto: Timeout 30000ms exceeded",
      retryCount: 0
    });

    const coverage = store.getKeywordCoverageSummary(7, 1);
    expect(coverage).toEqual({
      jobs: 2,
      partialJobs: 1,
      topKeywords: [{ keyword: "beta", partialJobs: 1 }]
    });

    const summary = store.getCollectFailureSummary(7, 1);
    const diagnostics = extractCollectFailureDiagnostics(summary);
    expect(diagnostics.byErrorCategory).toEqual({ blocked: 1, timeout: 1 });
    expect(diagnostics.byMarketplace).toEqual([
      { marketplace: "amazon.com", totalJobs: 3, failedJobs: 1, blockedJobs: 1 },
      { marketplace: "amazon.co.uk", totalJobs: 1, failedJobs: 1, blockedJobs: 0 }
    ]);
  });
});
