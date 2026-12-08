import type { Browser, BrowserContext, Page } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CollectedReview } from "@amazon-monitor/shared";
import { AmazonSignInWallError } from "./page-guards.js";
import { resetSharedReviewRequestPacer, sharedReviewRequestPacer } from "./review-rate-limiter.js";
import {
  NO_REVIEWS_TEXT,
  PlaywrightAmazonReviewCollector,
  dedupeCollectedReviews,
  reviewLanguageFor,
  shouldCollectCriticalPass,
  shouldCollectTopPass,
  shouldCollectTopStarPass,
  type ReviewBrowserDeps
} from "./review-collector.js";
import { buildReviewPageUrl } from "./urls.js";

afterEach(() => {
  vi.unstubAllEnvs();
  resetSharedReviewRequestPacer();
});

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

describe("review localization & collection policy", () => {
  it("maps amazon.com.au to en_AU and matches ES/IT empty review text", () => {
    expect(reviewLanguageFor("amazon.com.au")).toBe("en_AU");
    expect(reviewLanguageFor("amazon.de")).toBe("de_DE");
    expect(NO_REVIEWS_TEXT.test("No hay reseñas de clientes todavía")).toBe(true);
    expect(NO_REVIEWS_TEXT.test("Non ci sono ancora recensioni")).toBe(true);
  });

  it("paginates critical, helpful, and five_star supplement passes from page 1", async () => {
    vi.stubEnv("AMAZON_REVIEW_MIN_REQUEST_INTERVAL_MS", "0");
    vi.stubEnv("AMAZON_REVIEW_JITTER_MS", "0");
    vi.stubEnv("AMAZON_REVIEW_MAX_PAGES", "1");
    vi.stubEnv("AMAZON_REVIEW_CRITICAL_PAGES", "1");
    vi.stubEnv("AMAZON_REVIEW_TOP_PASS_PAGES", "1");
    vi.stubEnv("AMAZON_REVIEW_TOP_STAR_PAGES", "1");
    vi.stubEnv("AMAZON_REVIEW_TOP_PASS_THRESHOLD", "20");
    vi.stubEnv("AMAZON_REVIEW_TOP_STAR_POSITIVE_SHARE", "90");
    resetSharedReviewRequestPacer();

    const visitedUrls: string[] = [];
    const waitForTimeout = vi.fn(async () => undefined);
    const page = {
      route: vi.fn(async () => undefined),
      goto: vi.fn(async (url: string) => {
        visitedUrls.push(url);
        return { status: () => 200, headers: () => ({}) };
      }),
      url: vi.fn(() => visitedUrls[visitedUrls.length - 1] ?? "https://www.amazon.com/product-reviews/B0SUPP0001/"),
      title: vi.fn(async () => "Amazon.com: Customer reviews"),
      waitForTimeout,
      locator: vi.fn(() => ({
        first: vi.fn().mockReturnThis(),
        isVisible: vi.fn(async () => true),
        waitFor: vi.fn(async () => undefined),
        innerText: vi.fn(async () => "Customer reviews"),
        count: vi.fn(async () => 0),
        or: vi.fn().mockReturnThis(),
        filter: vi.fn().mockReturnThis()
      })),
      evaluate: vi.fn(async () => [
        {
          externalId: "R1",
          ratingText: "4.0 out of 5 stars",
          title: "Good",
          body: "Works",
          dateText: "Reviewed in the United States on November 20, 2026",
          reviewerName: "Tester",
          variantText: "",
          verifiedText: "Verified Purchase",
          helpfulText: ""
        },
        {
          externalId: "R2",
          ratingText: "4.0 out of 5 stars",
          title: "Nice",
          body: "Solid",
          dateText: "Reviewed in the United States on November 20, 2026",
          reviewerName: "Tester2",
          variantText: "",
          verifiedText: "Verified Purchase",
          helpfulText: ""
        },
        {
          externalId: "R3",
          ratingText: "3.0 out of 5 stars",
          title: "Okay",
          body: "Average",
          dateText: "Reviewed in the United States on November 20, 2026",
          reviewerName: "Tester3",
          variantText: "",
          verifiedText: "Verified Purchase",
          helpfulText: ""
        },
        {
          externalId: "R4",
          ratingText: "1.0 out of 5 stars",
          title: "Bad 4",
          body: "Bad",
          dateText: "Reviewed in the United States on November 20, 2026",
          reviewerName: "Tester4",
          variantText: "",
          verifiedText: "Verified Purchase",
          helpfulText: ""
        },
        {
          externalId: "R5",
          ratingText: "2.0 out of 5 stars",
          title: "Bad 5",
          body: "Bad",
          dateText: "Reviewed in the United States on November 20, 2026",
          reviewerName: "Tester5",
          variantText: "",
          verifiedText: "Verified Purchase",
          helpfulText: ""
        }
      ]),
      close: vi.fn(async () => undefined),
      screenshot: vi.fn(async () => undefined)
    } as unknown as Page;

    const browser = { isConnected: () => true } as unknown as Browser;
    const context = {
      newPage: vi.fn(async () => page),
      close: vi.fn(async () => undefined)
    } as unknown as BrowserContext;
    const deps: ReviewBrowserDeps = {
      acquireBrowser: vi.fn(async () => ({ browser, release: vi.fn() })),
      createContext: vi.fn(async () => context)
    };

    const collector = new PlaywrightAmazonReviewCollector(deps);
    const pages = await collector.collect(
      { asin: "B0SUPP0001", marketplace: "amazon.com", maxPages: 1 },
      "2026-12-07"
    );

    expect(pages).toHaveLength(4);
    expect(visitedUrls).toHaveLength(4);
    expect(visitedUrls[0]).not.toContain("pageNumber=");
    expect(visitedUrls[1]).toContain("filterByStar=critical");
    expect(visitedUrls[1]).not.toContain("pageNumber=2");
    expect(visitedUrls[2]).toContain("sortBy=helpful");
    expect(visitedUrls[2]).not.toContain("pageNumber=3");
    expect(visitedUrls[3]).toContain("filterByStar=five_star");
    expect(visitedUrls[3]).not.toContain("pageNumber=4");
    expect(waitForTimeout).not.toHaveBeenCalled();
  });

  it("notes Retry-After on HTTP 429 and detects /ap/signin without retrying", async () => {
    vi.stubEnv("AMAZON_REVIEW_MIN_REQUEST_INTERVAL_MS", "0");
    vi.stubEnv("AMAZON_REVIEW_JITTER_MS", "0");
    vi.stubEnv("AMAZON_REVIEW_RETRIES", "3");
    resetSharedReviewRequestPacer();

    const makeCollectorWithResponse = (url: string, status: number, retryAfter?: string) => {
      const page = {
        route: vi.fn(async () => undefined),
        goto: vi.fn(async () => ({
          status: () => status,
          headers: () => (retryAfter ? { "retry-after": retryAfter } : {})
        })),
        url: vi.fn(() => url),
        title: vi.fn(async () => "Amazon"),
        locator: vi.fn(() => ({
          first: vi.fn().mockReturnThis(),
          isVisible: vi.fn(async () => false),
          innerText: vi.fn(async () => "Sign in"),
          count: vi.fn(async () => 0)
        })),
        close: vi.fn(async () => undefined),
        screenshot: vi.fn(async () => undefined)
      } as unknown as Page;

      const context = {
        newPage: vi.fn(async () => page),
        close: vi.fn(async () => undefined)
      } as unknown as BrowserContext;
      const deps: ReviewBrowserDeps = {
        acquireBrowser: vi.fn(async () => ({ browser: {} as Browser, release: vi.fn() })),
        createContext: vi.fn(async () => context)
      };
      return { collector: new PlaywrightAmazonReviewCollector(deps), page };
    };

    const throttled = makeCollectorWithResponse("https://www.amazon.com/product-reviews/B0RATE429/", 429, "45");
    await expect(
      throttled.collector.collect({ asin: "B0RATE429", marketplace: "amazon.com" }, "2026-12-07")
    ).rejects.toMatchObject({ name: "AmazonThrottleError", httpStatus: 429, retryAfterMs: 45_000 });
    expect(throttled.page.goto).toHaveBeenCalledTimes(1);
    expect(sharedReviewRequestPacer().cooldownRemainingMs()).toBeGreaterThan(30_000);

    resetSharedReviewRequestPacer();
    const signIn = makeCollectorWithResponse("https://www.amazon.com/ap/signin?openid.return_to=reviews", 200);
    await expect(
      signIn.collector.collect({ asin: "B0SIGNIN1", marketplace: "amazon.com" }, "2026-12-07")
    ).rejects.toBeInstanceOf(AmazonSignInWallError);
    expect(signIn.page.goto).toHaveBeenCalledTimes(1);
  });
});
