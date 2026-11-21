import { describe, expect, it } from "vitest";
import type { ProductReview } from "@amazon-monitor/shared";
import { buildReviewVocSummary, type ReviewVocWindowStats } from "./review-voc-service.js";

const product = {
  productId: 7,
  orgId: 1,
  sku: "SKU-1",
  asin: "B0SERVICE",
  marketplace: "amazon.com",
  brand: null,
  productTitle: "Service product"
};

const freshness = {
  dataSource: "manual",
  lastSyncedAt: "2026-05-16T00:00:00.000Z",
  syncStatus: "manual" as const,
  syncError: null
};

function review(id: number, rating: number, sentiment: ProductReview["sentiment"], topics: string[] = []): ProductReview {
  return {
    id,
    productId: product.productId,
    reviewDate: "2026-05-01",
    externalReviewId: null,
    rating,
    title: `Review ${id}`,
    body: "body",
    reviewerName: null,
    variant: null,
    verifiedPurchase: true,
    helpfulVotes: null,
    sentiment,
    topics,
    dataSource: "manual",
    lastSyncedAt: null,
    syncStatus: "manual",
    syncError: null,
    createdAt: "2026-05-01T00:00:00.000Z"
  };
}

describe("buildReviewVocSummary", () => {
  it("uses full-window stats instead of the recent review sample", () => {
    const recent = [review(1, 5, "positive")];
    const windowStats: ReviewVocWindowStats = {
      reviewCount: 210,
      negativeCount: 80,
      neutralCount: 0,
      positiveCount: 130,
      ratingSum: 80 * 1 + 130 * 5,
      topTopics: [{ topic: "quality", mentionCount: 80, negativeCount: 80, sampleReviewIds: [3, 2, 1] }],
      recentReviews: recent
    };

    const summary = buildReviewVocSummary({ product, windowStats, date: "2026-05-16", freshness });

    expect(summary.reviewCount).toBe(210);
    expect(summary.negativeCount).toBe(80);
    expect(summary.positiveCount).toBe(130);
    expect(summary.negativeRate).toBeCloseTo(80 / 210, 2);
    expect(summary.averageRating).toBeCloseTo((80 + 650) / 210, 2);
    expect(summary.recentReviews).toEqual(recent);
    expect(summary.topTopics).toEqual(windowStats.topTopics);
    expect(summary.level).toBe("risk");
    expect(summary.issues.map((issue) => issue.type)).toEqual(["negative_cluster", "low_rating", "topic_cluster"]);
  });

  it("still summarizes a supplied review list when no window stats are passed", () => {
    const reviews = [
      review(1, 5, "positive"),
      review(2, 5, "positive"),
      review(3, 2, "negative", ["noise"])
    ];
    const summary = buildReviewVocSummary({ product, reviews, freshness });
    expect(summary.reviewCount).toBe(3);
    expect(summary.negativeCount).toBe(1);
    expect(summary.averageRating).toBe(4);
    expect(summary.topTopics[0]?.topic).toBe("noise");
    expect(summary.issues).toEqual([]);
  });

  it("reports a data gap when the window is empty", () => {
    const summary = buildReviewVocSummary({
      product,
      windowStats: {
        reviewCount: 0,
        negativeCount: 0,
        neutralCount: 0,
        positiveCount: 0,
        ratingSum: 0,
        topTopics: [],
        recentReviews: []
      },
      freshness
    });
    expect(summary.averageRating).toBeNull();
    expect(summary.negativeRate).toBe(0);
    expect(summary.level).toBe("watch");
    expect(summary.issues[0]?.type).toBe("data_gap");
  });
});
