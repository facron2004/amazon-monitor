import { describe, expect, it } from "vitest";
import type { CollectedReview } from "@amazon-monitor/shared";
import {
  dedupeCollectedReviews,
  shouldCollectCriticalPass,
  shouldCollectTopPass,
  shouldCollectTopStarPass
} from "./review-collector.js";
import { buildReviewPageUrl } from "./urls.js";

const review = (overrides: Partial<CollectedReview> = {}): CollectedReview => ({
  externalReviewId: null,
  rating: 5,
  title: "Great",
  body: "Works well",
  reviewDate: "2026-11-20",
  reviewerName: null,
  variant: null,
  verifiedPurchase: false,
  helpfulVotes: null,
  ...overrides
});

describe("buildReviewPageUrl with the critical filter", () => {
  it("keeps the natural URL when no filter is requested", () => {
    const url = buildReviewPageUrl("amazon.com", "B0CRIT0001", 1);
    expect(url).toContain("sortBy=recent");
    expect(url).not.toContain("filterByStar");
  });

  it("adds filterByStar for the critical pass", () => {
    const url = buildReviewPageUrl("amazon.com", "B0CRIT0001", 2, { filterByStar: "critical" });
    expect(url).toContain("filterByStar=critical");
    expect(url).toContain("pageNumber=2");
  });

  it("switches to the helpful sort for the top pass", () => {
    const url = buildReviewPageUrl("amazon.com", "B0CRIT0001", 1, { sortBy: "helpful" });
    expect(url).toContain("sortBy=helpful");
    expect(url).not.toContain("filterByStar");
  });
});

describe("shouldCollectCriticalPass", () => {
  const page = (reviews: CollectedReview[]) => ({
    pageNo: 1,
    reviews,
    url: "https://amazon.com/product-reviews/B0CRIT0001/",
    zeroReviewPage: false
  });

  it("asks for critical reviews when the recent list is light on negatives", () => {
    expect(shouldCollectCriticalPass({ pages: [page([review()])], threshold: 3, maxPages: 1 })).toBe(true);
    expect(
      shouldCollectCriticalPass({
        pages: [page([review({ rating: 1 }), review({ rating: 2 })])],
        threshold: 3,
        maxPages: 1
      })
    ).toBe(true);
  });

  it("skips the pass when negatives are already sufficient or it is disabled", () => {
    expect(
      shouldCollectCriticalPass({
        pages: [page([review({ rating: 1 }), review({ rating: 1 }), review({ rating: 2 })])],
        threshold: 3,
        maxPages: 1
      })
    ).toBe(false);
    expect(shouldCollectCriticalPass({ pages: [page([])], threshold: 3, maxPages: 0 })).toBe(false);
    expect(shouldCollectCriticalPass({ pages: [page([])], threshold: 0, maxPages: 1 })).toBe(false);
  });
});

describe("dedupeCollectedReviews", () => {
  it("drops reviews repeated across recent and critical pages", () => {
    const duplicates = [
      review({ externalReviewId: "R123", rating: 1 }),
      review({ externalReviewId: "R123", rating: 1 }),
      review({ title: "Same", body: "body", reviewDate: "2026-11-20" }),
      review({ title: "Same", body: "body", reviewDate: "2026-11-20" }),
      review({ title: "Other", body: "body", reviewDate: "2026-11-20" })
    ];
    expect(dedupeCollectedReviews(duplicates)).toHaveLength(3);
  });
});

describe("shouldCollectTopPass", () => {
  const page = (reviews: CollectedReview[]) => ({
    pageNo: 1,
    reviews,
    url: "https://amazon.com/product-reviews/B0CRIT0001/",
    zeroReviewPage: false
  });

  it("asks for helpful reviews when the list is sparse", () => {
    expect(shouldCollectTopPass({ pages: [page([review()])], threshold: 8, maxPages: 1 })).toBe(true);
    expect(shouldCollectTopPass({ pages: [], threshold: 8, maxPages: 1 })).toBe(true);
  });

  it("skips the pass when enough reviews were collected or it is disabled", () => {
    const eight = Array.from({ length: 8 }, (_, index) => review({ externalReviewId: `R${index}` }));
    expect(shouldCollectTopPass({ pages: [page(eight)], threshold: 8, maxPages: 1 })).toBe(false);
    expect(shouldCollectTopPass({ pages: [page([])], threshold: 8, maxPages: 0 })).toBe(false);
  });
});

describe("shouldCollectTopStarPass", () => {
  const page = (ratings: number[]) => ({
    pageNo: 1,
    url: "https://www.amazon.com/product-reviews/B0TEST/",
    zeroReviewPage: false,
    reviews: ratings.map((rating) => review({ rating }))
  });

  it("runs when the recent sample skews negative", () => {
    expect(shouldCollectTopStarPass({ pages: [page([1, 2, 2, 3, 1])] })).toBe(true);
  });

  it("skips when the sample is positive or too small", () => {
    expect(shouldCollectTopStarPass({ pages: [page([5, 5, 4, 4, 5])] })).toBe(false);
    expect(shouldCollectTopStarPass({ pages: [page([1, 2])] })).toBe(false);
  });

  it("honours a custom threshold", () => {
    expect(shouldCollectTopStarPass({ pages: [page([1, 5, 5, 5, 5])], threshold: 90 })).toBe(true);
    expect(shouldCollectTopStarPass({ pages: [page([1, 5, 5, 5, 5])], threshold: 50 })).toBe(false);
  });
});

describe("buildReviewPageUrl with the five-star filter", () => {
  it("adds filterByStar=five_star for the positive supplement", () => {
    const url = buildReviewPageUrl("amazon.com", "B0STAR0001", 1, { filterByStar: "five_star" });
    expect(url).toContain("filterByStar=five_star");
  });
});
