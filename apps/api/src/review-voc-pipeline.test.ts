import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CollectedReview } from "@amazon-monitor/shared";
import { AmazonThrottleError } from "./amazon/page-guards.js";
import {
  getReviewCollectionBreakerState,
  resetReviewCollectionCircuitBreaker,
  runReviewVocCollectionForAll,
  runReviewVocCollectionForProduct
} from "./review-voc-pipeline.js";
import type { AmazonReviewCollector, CollectedReviewPage, ReviewCollectTarget } from "./amazon/review-collector.js";
import { createStore, initSchema } from "./store.js";
import { extractTaskLogTelemetry } from "./store/operational-store.js";

class StubReviewCollector implements AmazonReviewCollector {
  public calls: ReviewCollectTarget[] = [];
  public pagesByAsin: Record<string, CollectedReviewPage[]> = {};
  public errorByAsin: Record<string, Error> = {};

  public async collect(target: ReviewCollectTarget, _date: string, _options?: { signal?: AbortSignal }): Promise<CollectedReviewPage[]> {
    this.calls.push(target);
    const error = this.errorByAsin[target.asin];
    if (error) throw error;
    return this.pagesByAsin[target.asin] ?? [];
  }
}

function review(partial: Partial<CollectedReview>): CollectedReview {
  return {
    externalReviewId: "RTEST000001",
    rating: 5,
    title: "Great product",
    body: "Works exactly as described.",
    reviewDate: "2026-05-15",
    reviewerName: "Alice",
    variant: null,
    verifiedPurchase: true,
    helpfulVotes: 3,
    ...partial
  };
}

describe("review VOC collection pipeline", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  let collector: StubReviewCollector;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    store = createStore(db);
    collector = new StubReviewCollector();
    resetReviewCollectionCircuitBreaker();
    delete process.env.AMAZON_REVIEW_SYNC_TTL_HOURS;
    delete process.env.AMAZON_REVIEW_BREAKER_THRESHOLD;
  });

  afterEach(() => {
    resetReviewCollectionCircuitBreaker();
    delete process.env.AMAZON_REVIEW_SYNC_TTL_HOURS;
    delete process.env.AMAZON_REVIEW_BREAKER_THRESHOLD;
    db.close();
  });

  function seedProduct(asin = "B0TESTSKU01") {
    return store.createProduct({
      orgId: 1,
      marketplace: "amazon.com",
      sku: "SKU-" + asin,
      asin,
      title: "Test Product",
      status: "active"
    });
  }

  it("stores collected reviews and records a successful sync state", async () => {
    const product = seedProduct();
    collector.pagesByAsin[product.asin] = [
      {
        pageNo: 1,
        url: "https://www.amazon.com/product-reviews/" + product.asin + "/",
        zeroReviewPage: false,
        reviews: [
          review({ externalReviewId: "R1", rating: 4, title: "Good", body: "Solid build." }),
          review({ externalReviewId: "R2", rating: 1, title: "Broken", body: "Arrived broken.", reviewDate: null })
        ]
      }
    ];

    const result = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });

    expect(result.status).toBe("success");
    expect(result.successCount).toBe(1);
    const stored = store.listProductReviews({ productId: product.id });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ externalReviewId: "R1", dataSource: "amazon_playwright", syncStatus: "success" });
    const syncState = store.getProductReviewSyncState(product.id);
    expect(syncState).toMatchObject({ syncStatus: "success", reviewCount: 1, blockedCount: 0, blockedUntil: null });
    expect(syncState?.lastSuccessAt).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
  });

  it("records the critical-review pass in the task log", async () => {
    const product = seedProduct("B0CRITPASS1");
    collector.pagesByAsin[product.asin] = [
      {
        pageNo: 1,
        url: "https://www.amazon.com/product-reviews/" + product.asin + "/",
        zeroReviewPage: false,
        reviews: [review({ externalReviewId: "RCRIT1", rating: 3, reviewDate: "2026-05-15" })]
      },
      {
        pageNo: 2,
        url: "https://www.amazon.com/product-reviews/" + product.asin + "/?filterByStar=critical",
        zeroReviewPage: false,
        filterByStar: "critical",
        reviews: [
          review({ externalReviewId: "RCRIT2", rating: 1, reviewDate: "2026-05-14", title: "Leaks", body: "It leaks" })
        ]
      },
      {
        pageNo: 3,
        url: "https://www.amazon.com/product-reviews/" + product.asin + "/?sortBy=helpful",
        zeroReviewPage: false,
        sortBy: "helpful",
        reviews: [
          review({ externalReviewId: "RHELP1", rating: 2, reviewDate: "2026-05-13", title: "Noisy", body: "Very loud" })
        ]
      }
    ];

    const result = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });

    expect(result.status).toBe("success");
    expect(result.criticalPageCount).toBe(1);
    expect(result.criticalReviewCount).toBe(1);
    const log = store.listTaskLogs(10)[0];
    expect(log).toMatchObject({
      criticalPageCount: 1,
      criticalReviewCount: 1,
      helpfulPageCount: 1,
      helpfulReviewCount: 1,
      pageCount: 3
    });
  });

  it("stores reviews from the five-star supplement pass", async () => {
    const product = seedProduct("B0STARPASS1");
    collector.pagesByAsin[product.asin] = [
      {
        pageNo: 1,
        url: "https://www.amazon.com/product-reviews/" + product.asin + "/",
        zeroReviewPage: false,
        reviews: [review({ externalReviewId: "RSTAR1", rating: 2, reviewDate: "2026-05-15" })]
      },
      {
        pageNo: 2,
        url: "https://www.amazon.com/product-reviews/" + product.asin + "/?filterByStar=critical",
        zeroReviewPage: false,
        filterByStar: "critical",
        reviews: [review({ externalReviewId: "RSTAR2", rating: 1, reviewDate: "2026-05-14" })]
      },
      {
        pageNo: 3,
        url: "https://www.amazon.com/product-reviews/" + product.asin + "/?sortBy=helpful",
        zeroReviewPage: false,
        sortBy: "helpful",
        reviews: [review({ externalReviewId: "RSTAR3", rating: 3, reviewDate: "2026-05-13" })]
      },
      {
        pageNo: 4,
        url: "https://www.amazon.com/product-reviews/" + product.asin + "/?filterByStar=five_star",
        zeroReviewPage: false,
        filterByStar: "five_star",
        reviews: [review({ externalReviewId: "RSTAR4", rating: 5, reviewDate: "2026-05-12", title: "Lovely" })]
      }
    ];

    const result = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });

    expect(result.status).toBe("success");
    const stored = store.listProductReviews({ productId: product.id });
    expect(stored.map((item) => item.externalReviewId)).toEqual(
      expect.arrayContaining(["RSTAR1", "RSTAR2", "RSTAR3", "RSTAR4"])
    );
    const log = store.listTaskLogs(10)[0];
    expect(log.pageCount).toBe(4);
    expect(log.topStarPageCount).toBe(1);
    expect(log.topStarReviewCount).toBe(1);
    expect(log.criticalPageCount).toBe(1);
    expect(log.helpfulPageCount).toBe(1);
  });

  it("skips the collection entirely while the sync state is fresh within the TTL", async () => {
    const product = seedProduct();
    collector.pagesByAsin[product.asin] = [
      { pageNo: 1, url: "u", zeroReviewPage: false, reviews: [review({})] }
    ];
    await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });
    expect(collector.calls).toHaveLength(1);
    const logsAfterCollect = store.listTaskLogs(10);

    const second = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });

    expect(second.status).toBe("success");
    expect(second.id).toBe(0);
    expect(second.retryable).toBeUndefined();
    expect(collector.calls).toHaveLength(1);
    // A TTL skip completes the job without another success (or failed) log.
    expect(store.listTaskLogs(10)).toEqual(logsAfterCollect);
  });

  it("counts every stored review when the history is larger than one list page", async () => {
    const product = seedProduct();
    const storedReviews = Array.from({ length: 1001 }, (_, index) => review({
      externalReviewId: `R${index}`,
      reviewDate: "2026-05-15",
      title: `Review ${index}`,
      body: `Body ${index}`
    }));
    for (const stored of storedReviews.slice(0, 1000)) {
      store.upsertProductReview({
        productId: product.id,
        reviewDate: stored.reviewDate ?? "2026-05-15",
        externalReviewId: stored.externalReviewId,
        rating: stored.rating,
        title: stored.title,
        body: stored.body,
        verifiedPurchase: stored.verifiedPurchase,
        dataSource: "amazon_playwright"
      });
    }
    collector.pagesByAsin[product.asin] = [
      { pageNo: 1, url: "u", zeroReviewPage: false, reviews: [storedReviews[1000]!] }
    ];

    await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });

    expect(store.getProductReviewSyncState(product.id)?.reviewCount).toBe(1001);
  });

  it("records a partial extraction as a retryable failure without refreshing the TTL", async () => {
    const product = seedProduct();
    collector.pagesByAsin[product.asin] = [
      {
        pageNo: 1,
        url: "u",
        zeroReviewPage: false,
        reviews: [review({ externalReviewId: "R-NODATE", reviewDate: null })]
      }
    ];

    const result = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });

    expect(result.status).toBe("failed");
    expect(result.retryable).toBe(true);
    expect(result.retryAfterMs).toBeUndefined();
    expect(result.failCount).toBe(1);
    const syncState = store.getProductReviewSyncState(product.id);
    expect(syncState).toMatchObject({ syncStatus: "partial", reviewCount: 0, lastSuccessAt: null, nextDueAt: null });
    expect(syncState?.syncError).toEqual(expect.any(String));

    collector.pagesByAsin[product.asin] = [
      { pageNo: 1, url: "u", zeroReviewPage: false, reviews: [review({ externalReviewId: "R-OK" })] }
    ];
    const retried = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });
    expect(retried.status).toBe("success");
    expect(collector.calls).toHaveLength(2);
  });

  it("re-collects when the TTL has expired and honours forceRefresh", async () => {
    const product = seedProduct();
    collector.pagesByAsin[product.asin] = [
      { pageNo: 1, url: "u", zeroReviewPage: false, reviews: [review({})] }
    ];
    await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });

    await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector, forceRefresh: true });

    expect(collector.calls).toHaveLength(2);
  });

  it("records a per-product cooldown and a retryable failure when Amazon blocks the review page", async () => {
    const product = seedProduct();
    collector.errorByAsin[product.asin] = new Error(
      "Amazon blocked review collection for ASIN " + product.asin + " page 1. Screenshot: data/x.png"
    );

    const result = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });

    expect(result.status).toBe("failed");
    expect(result.retryable).toBe(true);
    expect(result.retryAfterMs).toBeGreaterThan(0);
    const syncState = store.getProductReviewSyncState(product.id);
    expect(syncState).toMatchObject({ syncStatus: "failed", blockedCount: 1 });
    expect(syncState?.blockedUntil).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));

    // While the per-product cooldown is active, the product fails fast with a
    // cooldown error and no additional page visit.
    const callsBefore = collector.calls.length;
    const cooldownResult = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });
    expect(cooldownResult.status).toBe("failed");
    expect(cooldownResult.retryAfterMs).toBeGreaterThan(0);
    expect(collector.calls.length).toBe(callsBefore);
  });

  it("trips the process-wide circuit breaker after repeated blocks and fails fast", async () => {
    process.env.AMAZON_REVIEW_BREAKER_THRESHOLD = "2";
    const blocker = new StubReviewCollector();
    const blockedError = () => new Error("Amazon blocked review collection for ASIN X page 1. Screenshot: x.png");
    blocker.errorByAsin["B0BLOCKED01"] = blockedError();
    blocker.errorByAsin["B0BLOCKED02"] = blockedError();

    const first = seedProduct("B0BLOCKED01");
    const second = seedProduct("B0BLOCKED02");
    const firstResult = await runReviewVocCollectionForProduct(store, first.id, "2026-05-16", { collector: blocker });
    const secondResult = await runReviewVocCollectionForProduct(store, second.id, "2026-05-16", { collector: blocker });
    expect(firstResult.status).toBe("failed");
    expect(secondResult.status).toBe("failed");
    expect(blocker.calls).toHaveLength(2);

    // The breaker has now tripped (threshold 2): the next product must fail
    // without any page visit at all.
    const third = seedProduct("B0BLOCKED03");
    blocker.pagesByAsin["B0BLOCKED03"] = [{ pageNo: 1, url: "u", zeroReviewPage: false, reviews: [review({})] }];
    const thirdResult = await runReviewVocCollectionForProduct(store, third.id, "2026-05-16", { collector: blocker });
    expect(thirdResult.status).toBe("failed");
    expect(thirdResult.errorMessage).toContain("paused after repeated blocks");
    expect(blocker.calls).toHaveLength(2);
  });

  it("treats a product without an ASIN as a terminal, non-retryable failure", async () => {
    const product = store.createProduct({
      orgId: 1,
      marketplace: "amazon.com",
      sku: "SKU-NOASIN",
      asin: "",
      title: "No ASIN product",
      status: "active"
    });

    const result = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });

    expect(result.status).toBe("failed");
    expect(result.retryable).toBe(false);
    expect(result.retryAfterMs).toBeUndefined();
    expect(collector.calls).toHaveLength(0);
  });

  it("treats an unknown product (or one from another org) as a terminal failure", async () => {
    const result = await runReviewVocCollectionForProduct(store, 424242, "2026-05-16", { collector });

    expect(result.status).toBe("failed");
    expect(result.retryable).toBe(false);
    expect(result.retryAfterMs).toBeUndefined();
  });

  it("collects only active products with an ASIN in the sweep helper", async () => {
    const active = seedProduct("B0ACTIVE001");
    store.createProduct({
      orgId: 1,
      marketplace: "amazon.com",
      sku: "SKU-PAUSED",
      asin: "B0PAUSED01",
      title: "Paused product",
      status: "paused"
    });
    store.createProduct({
      orgId: 1,
      marketplace: "amazon.com",
      sku: "SKU-NOASIN",
      asin: "",
      title: "No ASIN product",
      status: "active"
    });
    collector.pagesByAsin[active.asin] = [{ pageNo: 1, url: "u", zeroReviewPage: false, reviews: [review({})] }];

    const logs = await runReviewVocCollectionForAll(store, "2026-05-16", { collector });

    expect(logs).toHaveLength(1);
    expect(collector.calls.map((target) => target.asin)).toEqual(["B0ACTIVE001"]);
  });

  it("keeps forceRefresh from bypassing open circuit breakers and per-product cooldowns", async () => {
    const product = seedProduct("B0FORCEDLOCK");
    collector.errorByAsin[product.asin] = new Error(
      `Amazon blocked review collection for ASIN ${product.asin} page 1`
    );
    const first = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", { collector });
    expect(first.status).toBe("failed");
    expect(collector.calls).toHaveLength(1);

    // Even with forceRefresh: true, the per-product cooldown blocks another page visit.
    collector.errorByAsin = {};
    collector.pagesByAsin[product.asin] = [{ pageNo: 1, url: "u", zeroReviewPage: false, reviews: [review({})] }];
    const forcedDuringCooldown = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", {
      collector,
      forceRefresh: true
    });
    expect(forcedDuringCooldown).toMatchObject({
      status: "failed",
      retryable: true,
      deferredByCooldown: true
    });
    expect(forcedDuringCooldown.retryAfterMs).toBeGreaterThan(0);
    expect(collector.calls).toHaveLength(1);

    // Explicit ignoreCooldown: true overrides when operator/CLI demands it.
    const forcedOverride = await runReviewVocCollectionForProduct(store, product.id, "2026-05-16", {
      collector,
      forceRefresh: true,
      ignoreCooldown: true
    });
    expect(forcedOverride.status).toBe("success");
    expect(collector.calls).toHaveLength(2);
  });

  it("trips the breaker against forceRefresh retries and persists throttle telemetry", async () => {
    process.env.AMAZON_REVIEW_BREAKER_THRESHOLD = "2";
    const first = seedProduct("B0THROTTLE1");
    const second = seedProduct("B0THROTTLE2");
    const third = seedProduct("B0THROTTLE3");
    collector.errorByAsin[first.asin] = new AmazonThrottleError("HTTP 429 Too Many Requests", 429, 45_000);
    collector.errorByAsin[second.asin] = new AmazonThrottleError("HTTP 503 Service Unavailable", 503, 60_000);
    collector.pagesByAsin[third.asin] = [{ pageNo: 1, url: "u", zeroReviewPage: false, reviews: [review({})] }];

    const r1 = await runReviewVocCollectionForProduct(store, first.id, "2026-05-16", { collector });
    const r2 = await runReviewVocCollectionForProduct(store, second.id, "2026-05-16", { collector });
    expect(r1.retryAfterMs).toBeGreaterThanOrEqual(45_000);
    expect(r2.retryAfterMs).toBeGreaterThanOrEqual(60_000);
    expect(getReviewCollectionBreakerState()).toMatchObject({
      taskType: "review_voc_collect",
      consecutiveBlocks: 2
    });

    const telemetry = extractTaskLogTelemetry(store.listTaskLogs(10).find((entry) => entry.id === r1.id)!);
    expect(telemetry).toMatchObject({ errorCategory: "throttled", httpStatus: 429 });

    const r3 = await runReviewVocCollectionForProduct(store, third.id, "2026-05-16", {
      collector,
      forceRefresh: true
    });
    expect(r3).toMatchObject({
      status: "failed",
      retryable: true,
      deferredByCooldown: true
    });
    expect(collector.calls).toHaveLength(2);
  });
});
