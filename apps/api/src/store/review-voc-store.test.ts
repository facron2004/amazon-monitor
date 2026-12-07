import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";

describe("review VOC sync state store", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    store = createStore(db);
  });

  function seedProduct(asin = "B0SYNCSTATE") {
    return store.createProduct({
      orgId: 1,
      marketplace: "amazon.com",
      sku: "SKU-SYNC",
      asin,
      title: "Sync state product",
      status: "active"
    });
  }

  it("returns null when the product has no sync state", () => {
    const product = seedProduct();
    expect(store.getProductReviewSyncState(product.id)).toBeNull();
  });

  it("round-trips a sync state with patch semantics", () => {
    const product = seedProduct();
    store.upsertProductReviewSyncState({
      productId: product.id,
      lastAttemptAt: "2026-05-16T08:00:00.000Z",
      lastSuccessAt: "2026-05-16T08:00:00.000Z",
      nextDueAt: "2026-05-17T08:00:00.000Z",
      reviewCount: 12,
      syncStatus: "success"
    });

    const state = store.getProductReviewSyncState(product.id);
    expect(state).toMatchObject({
      productId: product.id,
      syncStatus: "success",
      reviewCount: 12,
      blockedCount: 0,
      blockedUntil: null
    });

    // Undefined fields keep the stored values; explicit fields replace them.
    store.upsertProductReviewSyncState({
      productId: product.id,
      syncStatus: "failed",
      syncError: "Amazon blocked review collection",
      blockedCount: 1,
      blockedUntil: "2026-05-16T09:00:00.000Z"
    });
    const patched = store.getProductReviewSyncState(product.id);
    expect(patched).toMatchObject({
      syncStatus: "failed",
      syncError: "Amazon blocked review collection",
      blockedCount: 1,
      blockedUntil: "2026-05-16T09:00:00.000Z",
      // kept from the previous write:
      lastSuccessAt: "2026-05-16T08:00:00.000Z",
      reviewCount: 12
    });

    const cleared = store.upsertProductReviewSyncState({
      productId: product.id,
      nextDueAt: null,
      syncError: null,
      blockedCount: 0,
      blockedUntil: null
    });
    expect(cleared).toMatchObject({
      orgId: product.orgId,
      lastAttemptAt: "2026-05-16T08:00:00.000Z",
      lastSuccessAt: "2026-05-16T08:00:00.000Z",
      nextDueAt: null,
      reviewCount: 12,
      syncStatus: "failed",
      syncError: null,
      blockedCount: 0,
      blockedUntil: null
    });
    expect(store.getProductReviewSyncState(product.id)).toEqual(cleared);
  });

  it("scopes reads by organization", () => {
    const product = seedProduct();
    store.upsertProductReviewSyncState({ productId: product.id, syncStatus: "success" });

    expect(store.getProductReviewSyncState(product.id, product.orgId)?.syncStatus).toBe("success");
    expect(store.getProductReviewSyncState(product.id, product.orgId + 999)).toBeNull();
  });

  it("rejects sync-state writes for unknown products", () => {
    expect(() => store.upsertProductReviewSyncState({ productId: 987654, syncStatus: "failed" })).toThrow();
  });

  it("batch upserts preserve the original review and apply repeated updates in input order", () => {
    const product = seedProduct();
    const input = {
      productId: product.id,
      reviewDate: "2026-05-16",
      title: "Stopped working",
      body: "The device broke after charging",
      rating: 1
    };
    const original = store.upsertProductReview(input);

    store.upsertProductReviews([
      { ...input, externalReviewId: null, helpfulVotes: 2 },
      { ...input, body: "Different review body", rating: 4 },
      { ...input, externalReviewId: "", rating: 2, helpfulVotes: 5, dataSource: "playwright", syncStatus: "success" }
    ]);

    expect(store.countProductReviews(product.id)).toBe(2);
    expect(store.listProductReviews({ productId: product.id })).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: original.id, createdAt: original.createdAt, body: input.body, rating: 2,
        helpfulVotes: 5, sentiment: "negative", dataSource: "playwright", syncStatus: "success"
      }),
      expect.objectContaining({ body: "Different review body", rating: 4 })
    ]));
  });

  it("rolls back earlier review batches when a later write fails", () => {
    const product = seedProduct();
    db.exec(`CREATE TRIGGER reject_review BEFORE INSERT ON own_product_reviews
      WHEN NEW.external_review_id = 'review-25' BEGIN SELECT RAISE(ABORT, 'rejected review'); END`);
    const inputs = Array.from({ length: 26 }, (_, index) => ({
      productId: product.id,
      reviewDate: "2026-05-16",
      externalReviewId: `review-${index}`,
      rating: 4,
      title: "Title",
      body: "Body"
    }));

    expect(() => store.upsertProductReviews(inputs)).toThrow("rejected review");
    expect(store.countProductReviews(product.id)).toBe(0);
  });
});

describe("review VOC summary queries", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    store = createStore(db);
  });

  function seedProduct(sku: string, asin: string, title = `${sku} title`, brand: string | null = null) {
    return store.createProduct({
      orgId: 1,
      marketplace: "amazon.com",
      sku,
      asin,
      title,
      brand,
      status: "active"
    });
  }

  function addReview(
    productId: number,
    reviewDate: string,
    rating: number,
    title: string,
    body: string,
    topics?: string[]
  ) {
    return store.upsertProductReview({
      productId,
      reviewDate,
      rating,
      title,
      body,
      topics,
      dataSource: "manual",
      lastSyncedAt: `${reviewDate}T12:00:00.000Z`,
      syncStatus: "manual"
    });
  }

  it("aggregates the full window instead of a 200-review sample", () => {
    const product = seedProduct("SKU-WINDOW", "B0WINDOW");
    for (let index = 0; index < 210; index += 1) {
      const negative = index < 80;
      addReview(
        product.id,
        "2026-05-01",
        negative ? 1 : 5,
        `Review ${index}`,
        negative ? "Broken and defective" : "Works well",
        negative ? ["quality"] : undefined
      );
    }
    addReview(product.id, "2026-03-01", 1, "Old review", "Broken long ago", ["quality"]);

    const summary = store.getReviewVocSummary(product.id, { date: "2026-05-16" });
    expect(summary).not.toBeNull();
    expect(summary?.reviewCount).toBe(210);
    expect(summary?.negativeCount).toBe(80);
    expect(summary?.positiveCount).toBe(130);
    expect(summary?.negativeRate).toBeCloseTo(80 / 210, 2);
    expect(summary?.averageRating).toBeCloseTo((80 * 1 + 130 * 5) / 210, 2);
    expect(summary?.recentReviews).toHaveLength(10);
    expect(summary?.topTopics[0]).toMatchObject({
      topic: "quality",
      mentionCount: 80,
      negativeCount: 80
    });
    expect(summary?.topTopics[0]?.sampleReviewIds).toHaveLength(3);
    expect(summary?.issues.some((issue) => issue.type === "negative_cluster")).toBe(true);
    expect(summary?.freshness.dataSource).toBe("manual");
  });

  it("matches review text inside the summary window and ignores older text", () => {
    const matched = seedProduct("SKU-QUIET", "B0QUIET", "Quiet product");
    const missed = seedProduct("SKU-OTHER", "B0OTHER", "Other product");
    addReview(matched.id, "2026-05-10", 2, "Motor problem", "The motor makes a distinctive rattle");
    addReview(missed.id, "2026-03-01", 2, "Old motor", "The distinctive rattle was last season");

    const summaries = store.listReviewVocSummaries({ date: "2026-05-16", q: "distinctive rattle" });
    expect(summaries.map((item) => item.sku)).toEqual(["SKU-QUIET"]);
    expect(summaries[0]?.reviewCount).toBe(1);

    const bySku = store.listReviewVocSummaries({ date: "2026-05-16", q: "sku-quiet" });
    expect(bySku.map((item) => item.productId)).toEqual([matched.id]);
  });

  it("keeps summary counts equal across a multi-product page", () => {
    const first = seedProduct("SKU-A", "B0PAGEA");
    const second = seedProduct("SKU-B", "B0PAGEB");
    addReview(first.id, "2026-05-12", 5, "Great", "Quiet and solid");
    addReview(first.id, "2026-05-11", 2, "Noisy", "Loud motor");
    addReview(second.id, "2026-05-09", 1, "Broken", "Stopped working");

    const summaries = store.listReviewVocSummaries({ date: "2026-05-16", orgId: 1 });
    const bySku = new Map(summaries.map((item) => [item.sku, item]));
    expect(bySku.get("SKU-A")).toMatchObject({ reviewCount: 2, negativeCount: 1, positiveCount: 1 });
    expect(bySku.get("SKU-B")).toMatchObject({ reviewCount: 1, negativeCount: 1, positiveCount: 0 });
    expect(bySku.get("SKU-A")?.recentReviews.map((review) => review.reviewDate)).toEqual(["2026-05-12", "2026-05-11"]);
  });

  it("keeps topic samples inside an explicit date window", () => {
    const product = seedProduct("SKU-TOPIC", "B0TOPIC");
    const outside = addReview(product.id, "2026-06-01", 1, "Outside", "Broken later", ["quality"]);
    const inside = addReview(product.id, "2026-05-01", 1, "Inside", "Broken now", ["quality"]);

    const summary = store.getReviewVocSummary(product.id, { startDate: "2026-04-01", endDate: "2026-05-15" });
    expect(summary?.topTopics[0]).toMatchObject({
      topic: "quality",
      mentionCount: 1,
      negativeCount: 1,
      sampleReviewIds: [inside.id]
    });
    expect(summary?.topTopics[0]?.sampleReviewIds).not.toContain(outside.id);
  });

  it("excludes reviews outside an explicit start and end date", () => {
    const product = seedProduct("SKU-RANGE", "B0RANGE");
    addReview(product.id, "2026-05-01", 5, "Inside", "Good");
    addReview(product.id, "2026-06-01", 1, "Outside", "Broken");

    const summary = store.getReviewVocSummary(product.id, { startDate: "2026-04-01", endDate: "2026-05-15" });
    expect(summary?.reviewCount).toBe(1);
    expect(summary?.positiveCount).toBe(1);
    expect(summary?.negativeCount).toBe(0);
    expect(summary?.date).toBe("2026-05-15");
  });
});

describe("review count", () => {
  it("counts stored reviews for one product without paging", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    try {
      const product = store.createProduct({
        orgId: 1,
        marketplace: "amazon.com",
        sku: "SKU-COUNT",
        asin: "B0COUNT001",
        title: "Count product",
        status: "active"
      });
      const other = store.createProduct({
        orgId: 1,
        marketplace: "amazon.com",
        sku: "SKU-OTHER",
        asin: "B0COUNT002",
        title: "Other product",
        status: "active"
      });
      expect(store.countProductReviews(product.id)).toBe(0);
      for (let index = 0; index < 3; index += 1) {
        store.upsertProductReview({
          productId: product.id,
          reviewDate: `2026-11-${20 + index}`,
          rating: 5,
          title: `Review ${index}`,
          body: "Great",
          externalReviewId: `R${index}`
        });
      }
      store.upsertProductReview({
        productId: other.id,
        reviewDate: "2026-11-20",
        rating: 1,
        title: "Bad",
        body: "Broken",
        externalReviewId: "ROTHER"
      });
      expect(store.countProductReviews(product.id)).toBe(3);
      expect(store.countProductReviews(other.id)).toBe(1);
    } finally {
      db.close();
    }
  });
});
