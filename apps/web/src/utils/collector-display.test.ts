import { describe, expect, it } from "vitest";
import type { CategoryMonitor, CollectJob, CollectTaskLog, KeywordMonitor, OwnedProductListItem } from "@amazon-monitor/shared";
import {
  matchCollectorLog,
  reviewVocEvidence,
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
