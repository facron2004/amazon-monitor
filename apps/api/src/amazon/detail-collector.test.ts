import type { BestSellerProductInput, CategoryMonitor, KeywordMonitor, SerpProductInput } from "@amazon-monitor/shared";
import type { Browser, BrowserContext } from "playwright";
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
vi.mock("./browser.js", async () => {
  const actual = await vi.importActual<typeof import("./browser.js")>("./browser.js");
  return {
    ...actual,
    setDeliveryZipCode: vi.fn(async () => undefined)
  };
});
import { setDeliveryZipCode } from "./browser.js";
import { createAmazonContext, isDeliveryZipInCooldown, resetDeliveryZipCooldown } from "./context.js";
import { collectBestSellerDetailBatch, collectMissingBestSellerDetails, collectPageProductDetailRanks, type BestSellerDetailCacheValue, type DetailRankCacheValue } from "./detail-collector.js";
import { detailCacheStats, resetDetailCacheStats } from "./detail-cache-stats.js";
import { applySearchDetailRanks, detailCacheKey, rememberBestSellerDetail, searchDetailCacheKey, searchDetailUrlKey } from "./detail-collector-cache.js";
import { DetailFailureBreaker } from "./detail-failure-breaker.js";
import { MarketplaceRedirectError } from "./marketplace-fidelity.js";
import { AmazonThrottleError } from "./page-guards.js";
import { ProxyPoolExhaustedError } from "./proxy-pool.js";
import { resetSharedDetailRequestPacer } from "./request-pacer.js";

beforeEach(() => {
  vi.stubEnv("AMAZON_DETAIL_MIN_REQUEST_INTERVAL_MS", "0");
  vi.stubEnv("AMAZON_DETAIL_JITTER_MS", "0");
  vi.stubEnv("AMAZON_DETAIL_BLOCK_PENALTY_MS", "0");
  vi.stubEnv("AMAZON_COLLECT_RETRY_JITTER_RATIO", "0");
  resetSharedDetailRequestPacer();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetSharedDetailRequestPacer();
  resetDeliveryZipCooldown();
});

describe("detail collector brand enrichment", () => {
  it("bypasses same-day bestseller detail cache for a forced refresh", async () => {
    const page = createMockDetailPage(
      createDetailPayload({
        title: "Fresh Antarctic Star Ice Maker",
        brand: "Antarctic Star",
        rating: 4.9,
        reviewCount: 4000
      })
    );
    const context = createMockContext([page]);
    const product = createBestSellerProduct({
      asin: "B0FORCE001",
      title: "Cached Ice Maker",
      brand: "Cached",
      productUrl: "https://www.amazon.com/dp/B0FORCE001"
    });
    const cache = new Map<string, BestSellerDetailCacheValue>([
      [detailCacheKey("2026-06-11", "amazon.com", product.asin), {
        title: "Cached Ice Maker",
        brand: "Cached",
        couponText: "old coupon",
        dealBadge: "old deal",
        rating: 3.1,
        reviewCount: 10,
        iceType: null,
        currentPrice: 10,
        originalPrice: 20,
        currency: "$",
        bsrRank: 99,
        bsrCategory: "Old"
      }]
    ]);

    const result = await collectMissingBestSellerDetails(
      context,
      createCategoryMonitor(),
      [product],
      1,
      "2026-06-11",
      cache,
      { forceRefresh: true }
    );

    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(result[0]).toMatchObject({ title: "Fresh Antarctic Star Ice Maker", rating: 4.9, reviewCount: 4000 });
  });

  it("does not apply an old search detail cache entry during a forced refresh", async () => {
    const page = createMockDetailPage(
      createDetailPayload({
        title: "Fresh Search Detail",
        brand: "FreshBrand",
        rating: 4.8,
        reviewCount: 321,
        bsrRank: 7,
        bsrCategory: "Ice Makers"
      })
    );
    const context = createMockContext([page]);
    const product = createSerpProduct({ asin: "B0FORCE002", title: "Cached Search Detail" });
    const cache = new Map<string, DetailRankCacheValue>([
      [searchDetailCacheKey(createKeywordMonitor(), "2026-06-11", product), {
        ...createDetailPayload(),
        title: "Cached Search Detail",
        brand: "CachedBrand",
        couponText: "old coupon",
        dealBadge: "old deal",
        rating: 3.2,
        reviewCount: 12,
        iceType: null,
        currentPrice: 10,
        originalPrice: 20,
        currency: "$",
        bsrRank: 99,
        bsrCategory: "Old",
        bsrText: "old",
        bestsellerRanks: [],
        detailCollectedAt: "2026-06-10T00:00:00.000Z"
      }]
    ]);

    const result = await collectPageProductDetailRanks(
      context,
      createKeywordMonitor(),
      [product],
      1,
      "2026-06-11",
      1,
      cache,
      { forceRefresh: true }
    );

    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(result.products[0]).toMatchObject({ title: "Fresh Search Detail", rating: 4.8, bsrRank: 7 });
  });

  it("shares one detail observation across keyword jobs while retaining each card's own fields", async () => {
    const page = createMockDetailPage(createDetailPayload({ currentPrice: 45, originalPrice: 70, reviewCount: 123, bsrRank: 5 }));
    const unusedPage = createMockDetailPage(createDetailPayload({ reviewCount: 999 }));
    const firstContext = createMockContext([page]);
    const secondContext = createMockContext([unusedPage]);
    const cache = new Map<string, DetailRankCacheValue>();
    const firstCard = createSerpProduct({
      asin: "B0TESTSER1",
      productUrl: "https://www.amazon.com/First-Ice-Maker/dp/B0TESTSER1/ref=sr_1_1?keywords=ice&qid=123",
      title: "First card", brand: "First brand", currentPrice: 60, originalPrice: 90, isSponsored: true
    });
    const secondCard = createSerpProduct({
      asin: "B0TESTSER1",
      productUrl: "https://www.amazon.com/Alternative-Ice-Maker/dp/B0TESTSER1/ref=sr_1_3?keywords=maker&qid=456",
      title: "Second card", brand: "Second brand", currentPrice: null, originalPrice: null, isSponsored: false
    });
    const firstKeyword = createKeywordMonitor();
    const secondKeyword = { ...firstKeyword, id: 2, keyword: "ice machine" };
    const [first, second] = await Promise.all([
      collectPageProductDetailRanks(firstContext, firstKeyword, [firstCard], 1, "2026-06-11", 1, cache),
      collectPageProductDetailRanks(secondContext, secondKeyword, [secondCard], 2, "2026-06-11", 1, cache)
    ]);

    expect([first.collectedCount, second.collectedCount]).toEqual([1, 0]);
    expect(secondContext.newPage).not.toHaveBeenCalled();
    expect(first.products[0]).toMatchObject({ ...firstCard, reviewCount: 123, bsrRank: 5 });
    expect(second.products[0]).toMatchObject({ ...secondCard, currentPrice: 45, originalPrice: 70, reviewCount: 123, bsrRank: 5 });
    expect(second.products[0].detailCollectedAt).toBe(first.products[0].detailCollectedAt);
    const cached = await collectPageProductDetailRanks(secondContext, secondKeyword, [secondCard], 1, "2026-06-11", 1, cache);
    expect(cached.products).toEqual(second.products);
    expect(secondContext.newPage).not.toHaveBeenCalled();
  });

  it("verifies the storefront when a shared detail did not need the check for its original card", async () => {
    const storeUrl = "https://www.amazon.com/stores/ExampleBrand";
    const detail = createDetailPayload({ storeUrl });
    const firstPage = createMockDetailPage(detail);
    const secondPage = createMockDetailPage(detail, "ExampleBrand");
    const cache = new Map<string, DetailRankCacheValue>();
    const keyword = createKeywordMonitor();
    const originalCard = createSerpProduct({ brand: "Acme" });
    const weakCard = { ...originalCard, brand: null };

    const [first, second] = await Promise.all([
      collectPageProductDetailRanks(createMockContext([firstPage]), keyword, [originalCard], 1, "2026-06-11", 1, cache),
      collectPageProductDetailRanks(createMockContext([secondPage]), keyword, [weakCard], 1, "2026-06-11", 1, cache)
    ]);

    expect(first.products[0].brand).toBe("Acme");
    expect(firstPage.goto).toHaveBeenCalledOnce();
    expect(second.products[0].brand).toBe("ExampleBrand");
    expect(secondPage.goto).toHaveBeenLastCalledWith(storeUrl, expect.objectContaining({ waitUntil: "domcontentloaded" }));
  });

  it("keeps keyword detail cache entries separate across delivery settings, tenants and product options", () => {
    const product = createSerpProduct();
    const keyword = createKeywordMonitor();
    const date = "2026-06-11";
    const key = searchDetailCacheKey(keyword, date, product);
    for (const settings of [{ zipCode: "10001" }, { language: "de_DE" }, { orgId: 2 }, { marketplace: "amazon.co.uk" }]) {
      expect(searchDetailCacheKey({ ...keyword, ...settings }, date, product)).not.toBe(key);
    }
    expect(searchDetailCacheKey(keyword, "2026-06-12", product)).not.toBe(key);
    expect(searchDetailCacheKey(keyword, date, { ...product, productUrl: `${product.productUrl}?th=1&psc=1` })).not.toBe(key);
  });

  it("makes an independent detail request for a forced refresh while a regular read is pending", async () => {
    const regularPage = createMockDetailPage(createDetailPayload({ reviewCount: 123 }));
    const forcedPage = createMockDetailPage(createDetailPayload({ reviewCount: 456 }));
    const resumeNavigation = pauseDetailNavigation(regularPage);
    const cache = new Map<string, DetailRankCacheValue>();
    const product = createSerpProduct();
    const keyword = createKeywordMonitor();
    const regular = collectPageProductDetailRanks(createMockContext([regularPage]), keyword, [product], 1, "2026-06-11", 1, cache);
    await vi.waitFor(() => expect(regularPage.goto).toHaveBeenCalledOnce());
    const forced = collectPageProductDetailRanks(createMockContext([forcedPage]), keyword, [product], 1, "2026-06-11", 1, cache, { forceRefresh: true });

    try {
      await vi.waitFor(() => expect(forcedPage.goto).toHaveBeenCalledOnce());
      expect((await forced).products[0].reviewCount).toBe(456);
    } finally {
      resumeNavigation();
      await regular;
    }
  });

  it.each(["owner", "waiting job"] as const)("keeps a keyword job independent when its %s is canceled", async (canceledJob) => {
    const firstPage = createMockDetailPage(createDetailPayload({ reviewCount: 123 }));
    const secondPage = createMockDetailPage(createDetailPayload({ reviewCount: 456 }));
    const firstContext = createMockContext([firstPage]);
    const secondContext = createMockContext([secondPage]);
    const owner = new AbortController();
    const waiter = new AbortController();
    const resumeNavigation = pauseDetailNavigation(firstPage);
    const cache = new Map<string, DetailRankCacheValue>();
    const product = createSerpProduct();
    const keyword = createKeywordMonitor();
    const first = collectPageProductDetailRanks(firstContext, keyword, [product], 1, "2026-06-11", 1, cache, { signal: owner.signal });
    await vi.waitFor(() => expect(firstPage.goto).toHaveBeenCalledOnce());
    const second = collectPageProductDetailRanks(secondContext, keyword, [product], 1, "2026-06-11", 1, cache, { signal: waiter.signal });

    expect(secondContext.newPage).not.toHaveBeenCalled();
    const cancelledResult = expect(canceledJob === "owner" ? first : second).rejects.toMatchObject({ name: "AbortError" });
    (canceledJob === "owner" ? owner : waiter).abort();
    if (canceledJob === "waiting job") await cancelledResult;
    resumeNavigation();
    await cancelledResult;

    const result = await (canceledJob === "owner" ? second : first);
    expect(result.products[0].reviewCount).toBe(canceledJob === "owner" ? 456 : 123);
    expect(secondContext.newPage).toHaveBeenCalledTimes(canceledJob === "owner" ? 1 : 0);
  });

  it("re-checks weak detail brands on the store page before saving", async () => {
    const page = createMockDetailPage(
      createDetailPayload({
        title: "Nugget Countertop Ice Maker",
        brand: "Nugget",
        storeUrl: "https://www.amazon.com/stores/AntarcticStar/page/123",
        currentPrice: 49.99,
        rating: 4.8,
        reviewCount: 3285,
        iceType: "nugget"
      }),
      "Antarctic Star"
    );
    const context = createMockContext([page]);
    const product = createBestSellerProduct({
      rank: 56,
      asin: "B0STORE001",
      title: "Nugget Countertop Ice Maker with Soft Chewable Ice",
      brand: "Nugget",
      productUrl: "https://www.amazon.com/dp/B0STORE001",
      currentPrice: 49.99,
      reviewCount: 3285
    });

    const result = await collectMissingBestSellerDetails(context, createCategoryMonitor(), [product], 2, "2026-06-11", new Map());

    expect(page.goto).toHaveBeenNthCalledWith(
      1,
      "https://www.amazon.com/dp/B0STORE001",
      expect.objectContaining({ waitUntil: "domcontentloaded", timeout: expect.any(Number) })
    );
    expect(page.goto).toHaveBeenNthCalledWith(
      2,
      "https://www.amazon.com/stores/AntarcticStar/page/123",
      expect.objectContaining({ waitUntil: "domcontentloaded", timeout: expect.any(Number) })
    );
    expect(result[0].brand).toBe("Antarctic Star");
  });

  it("collects bestseller details for weak brands outside the top detail ranks", async () => {
    const page = createMockDetailPage(
      createDetailPayload({
        title: "Antarctic Star Nugget Countertop Ice Maker",
        brand: "Antarctic Star",
        currentPrice: 49.99,
        originalPrice: 69.99,
        rating: 4.8,
        reviewCount: 3285,
        iceType: "nugget",
        dealBadge: "Limited time deal"
      })
    );
    const context = createMockContext([page]);
    const product = createBestSellerProduct({
      rank: 56,
      asin: "B0GZMVKJQ2",
      title: "Nugget Countertop Ice Maker with Soft Chewable Ice",
      brand: "Nugget",
      productUrl: "https://www.amazon.com/dp/B0GZMVKJQ2",
      currentPrice: 49.99,
      reviewCount: 3285
    });

    const result = await collectMissingBestSellerDetails(context, createCategoryMonitor(), [product], 2, "2026-06-11", new Map());

    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(page.goto).toHaveBeenCalledWith(
      "https://www.amazon.com/dp/B0GZMVKJQ2",
      expect.objectContaining({ waitUntil: "domcontentloaded", timeout: expect.any(Number) })
    );
    expect(result[0]).toMatchObject({
      asin: "B0GZMVKJQ2",
      title: "Antarctic Star Nugget Countertop Ice Maker",
      brand: "Antarctic Star",
      rating: 4.8,
      iceType: "nugget",
      dealBadge: "Limited time deal",
      originalPrice: 69.99
    });
  });

  it("collects bestseller details even for strong brands outside the old top-N threshold", async () => {
    const page = createMockDetailPage(
      createDetailPayload({
        title: "Acme Clear Ice Maker",
        brand: "Acme",
        rating: 4.7,
        reviewCount: 2420,
        iceType: "clear"
      })
    );
    const context = createMockContext([page]);
    const product = createBestSellerProduct({
      rank: 88,
      asin: "B0STRONG88",
      title: "Acme Ice Maker",
      brand: "Acme",
      productUrl: "https://www.amazon.com/dp/B0STRONG88",
      rating: 4.1,
      reviewCount: 100
    });

    const result = await collectMissingBestSellerDetails(context, createCategoryMonitor(), [product], 2, "2026-06-11", new Map());

    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(result[0]).toMatchObject({
      asin: "B0STRONG88",
      title: "Acme Clear Ice Maker",
      rating: 4.7,
      reviewCount: 2420,
      iceType: "clear"
    });
  });

  it("retries once when rating and review are not ready on the first detail parse", async () => {
    const page = createMockDetailPageSequence([
      createDetailPayload({
        title: "Silonn Nugget Ice Maker",
        brand: "Silonn",
        rating: null,
        reviewCount: null,
        iceType: "nugget"
      }),
      createDetailPayload({
        title: "Silonn Nugget Ice Maker",
        brand: "Silonn",
        rating: 4.3,
        reviewCount: 10,
        iceType: "nugget"
      })
    ]);
    const context = createMockContext([page]);
    const product = createBestSellerProduct({
      asin: "B0RETRY001",
      title: "Silonn Nugget Ice Maker",
      brand: "Silonn",
      productUrl: "https://www.amazon.com/dp/B0RETRY001",
      rating: null,
      reviewCount: null
    });

    const result = await collectMissingBestSellerDetails(context, createCategoryMonitor(), [product], 2, "2026-06-12", new Map());

    expect(page.evaluate).toHaveBeenCalledTimes(2);
    expect(result[0]).toMatchObject({
      rating: 4.3,
      reviewCount: 10
    });
  });

  it("uses the retried detail page promo state when a coupon or deal disappears", async () => {
    const page = createMockDetailPageSequence([
      createDetailPayload({
        title: "Silonn Nugget Ice Maker",
        brand: "Silonn",
        couponText: "Save $5.00 with coupon",
        dealBadge: "Prime Day Deal",
        rating: null,
        reviewCount: null,
        iceType: "nugget"
      }),
      createDetailPayload({
        title: "Silonn Nugget Ice Maker",
        brand: "Silonn",
        couponText: null,
        dealBadge: null,
        rating: 4.3,
        reviewCount: 10,
        iceType: "nugget"
      })
    ]);
    const context = createMockContext([page]);
    const product = createBestSellerProduct({
      asin: "B0PROMOEND",
      title: "Silonn Nugget Ice Maker",
      brand: "Silonn",
      productUrl: "https://www.amazon.com/dp/B0PROMOEND",
      couponText: "Save $5.00 with coupon",
      dealBadge: "Prime Day Deal",
      rating: null,
      reviewCount: null
    });

    const result = await collectMissingBestSellerDetails(context, createCategoryMonitor(), [product], 2, "2026-06-25", new Map());

    expect(page.evaluate).toHaveBeenCalledTimes(2);
    expect(result[0]).toMatchObject({
      couponText: null,
      dealBadge: null,
      rating: 4.3,
      reviewCount: 10
    });
  });

  it("reapplies the delivery zip and revisits the detail page when critical metrics are still missing", async () => {
    vi.mocked(setDeliveryZipCode).mockClear();
    const page = createMockDetailPageSequence([
      createDetailPayload({
        title: "Silonn Nugget Ice Maker",
        brand: "Silonn",
        rating: null,
        reviewCount: null,
        currentPrice: 279.96,
        dealBadge: "Limited time deal",
        iceType: "nugget"
      }),
      createDetailPayload({
        title: "Silonn Nugget Ice Maker",
        brand: "Silonn",
        rating: null,
        reviewCount: null,
        currentPrice: 279.96,
        dealBadge: "Limited time deal",
        iceType: "nugget"
      }),
      createDetailPayload({
        title: "Silonn Nugget Ice Maker",
        brand: "Silonn",
        rating: 4,
        reviewCount: 623,
        currentPrice: 279.96,
        originalPrice: 349.99,
        dealBadge: "Limited time deal",
        iceType: "nugget"
      })
    ]);
    const context = createMockContext([page]);
    const product = createBestSellerProduct({
      asin: "B0ZIPRETRY",
      title: "Silonn Nugget Ice Maker",
      brand: "Silonn",
      productUrl: "https://www.amazon.com/dp/B0ZIPRETRY",
      currentPrice: 279.96,
      rating: 4.3,
      reviewCount: null,
      dealBadge: "Limited time deal"
    });

    const result = await collectMissingBestSellerDetails(context, createCategoryMonitor(), [product], 2, "2026-06-12", new Map());

    expect(vi.mocked(setDeliveryZipCode)).toHaveBeenCalledWith(page, "amazon.com", undefined);
    expect(page.goto).toHaveBeenNthCalledWith(
      1,
      "https://www.amazon.com/dp/B0ZIPRETRY",
      expect.objectContaining({ waitUntil: "domcontentloaded", timeout: expect.any(Number) })
    );
    expect(page.goto).toHaveBeenNthCalledWith(
      2,
      "https://www.amazon.com/dp/B0ZIPRETRY",
      expect.objectContaining({ waitUntil: "domcontentloaded", timeout: expect.any(Number) })
    );
    expect(result[0]).toMatchObject({
      rating: 4,
      reviewCount: 623,
      originalPrice: 349.99
    });
  });

  it("shares successful ZIP recovery across product pages in the same context", async () => {
    const applyZip = vi
      .mocked(setDeliveryZipCode)
      .mockClear()
      .mockImplementation(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    const missing = createDetailPayload({ reviewCount: null });
    const recovered = createDetailPayload({ reviewCount: 123 });
    const pages = Array.from({ length: 4 }, () => createMockDetailPageSequence([missing, missing, recovered]));
    const context = createMockContext(pages.slice(0, 3));
    const otherContext = createMockContext(pages.slice(3));
    const products = pages.map((_, index) => createSerpProduct({
      asin: `B0ZIPTEST${index}`,
      productUrl: `https://www.amazon.com/dp/B0ZIPTEST${index}`,
      reviewCount: null
    }));
    const collect = (browserContext: BrowserContext, product: SerpProductInput) =>
      collectPageProductDetailRanks(browserContext, createKeywordMonitor(), [product], 1, "2026-06-12", 1, new Map());

    const results = await Promise.all(products.slice(0, 2).map((product) => collect(context, product)));
    results.push(await collect(context, products[2]));
    expect(applyZip).toHaveBeenCalledOnce();
    results.push(await collect(otherContext, products[3]));
    expect(applyZip).toHaveBeenCalledTimes(2);

    // The first two products were read before the ZIP landed, so both re-open the
    // page after recovery. The third product was read *after* the ZIP was verified:
    // its document is unchanged and re-reading it cannot produce new metrics, so it
    // keeps what the first read found instead of paying another settle + poll cycle.
    expect(results.map((result) => result.products[0].reviewCount)).toEqual([123, 123, null, 123]);
    expect(pages.slice(0, 3).map((page) => page.goto.mock.calls.length).sort()).toEqual([1, 2, 2]);
    expect(pages[3].goto).toHaveBeenCalledTimes(2);
  });

  it("still attempts ZIP recovery on another page when a shared attempt fails", async () => {
    const applyZip = vi.mocked(setDeliveryZipCode).mockClear().mockRejectedValueOnce(new Error("ZIP setup failed"));
    const missing = createDetailPayload({ reviewCount: null });
    const recovered = createDetailPayload({ reviewCount: 123 });
    const context = createMockContext([
      createMockDetailPageSequence([missing, missing]),
      createMockDetailPageSequence([missing, missing, recovered])
    ]);
    const products = [1, 2].map((index) => createSerpProduct({
      asin: `B0ZIPFAIL${index}`,
      productUrl: `https://www.amazon.com/dp/B0ZIPFAIL${index}`,
      reviewCount: null
    }));

    // Sequential products: a concurrent caller would just wait for the in-flight
    // attempt, so the retry-after-failure path is exercised one product at a time.
    const first = await collectPageProductDetailRanks(context, createKeywordMonitor(), [products[0]], 1, "2026-06-12", 1, new Map());
    const second = await collectPageProductDetailRanks(context, createKeywordMonitor(), [products[1]], 1, "2026-06-12", 1, new Map());

    expect(applyZip).toHaveBeenCalledTimes(2);
    expect([first, second].map((result) => result.products[0].reviewCount)).toEqual([null, 123]);
  });

  it("skips the redundant re-read for a metric-less product once the ZIP is verified", async () => {
    const applyZip = vi.mocked(setDeliveryZipCode).mockClear();
    const missing = createDetailPayload({ rating: null, reviewCount: null });
    const recovered = createDetailPayload({ rating: 4.5, reviewCount: 321 });
    const firstPage = createMockDetailPageSequence([missing, missing, recovered]);
    const secondPage = createMockDetailPageSequence([missing, missing, recovered]);
    const context = createMockContext([firstPage, secondPage]);
    const keyword = createKeywordMonitor();
    const product = (asin: string) => createSerpProduct({
      asin,
      productUrl: `https://www.amazon.com/dp/${asin}`,
      rating: null,
      reviewCount: null
    });

    const first = await collectPageProductDetailRanks(context, keyword, [product("B0ZIPONCE1")], 1, "2026-06-13", 1, new Map());
    const second = await collectPageProductDetailRanks(context, keyword, [product("B0ZIPONCE2")], 1, "2026-06-13", 1, new Map());

    // The first product pays the ZIP attempt + reload + re-read.
    expect(first.products[0]).toMatchObject({ rating: 4.5, reviewCount: 321 });
    expect(applyZip).toHaveBeenCalledOnce();
    expect(firstPage.evaluate).toHaveBeenCalledTimes(3);
    // The second document already reflects the verified ZIP: its first read already
    // polled for late metrics, so there is nothing a second read could add.
    expect(second.products[0]).toMatchObject({ rating: null, reviewCount: null });
    expect(secondPage.evaluate).toHaveBeenCalledTimes(2);
    expect(secondPage.goto).toHaveBeenCalledTimes(1);
  });

  it("reuses the ZIP verified when the browser context was created", async () => {
    const applyZip = vi.mocked(setDeliveryZipCode).mockClear();
    const missing = createDetailPayload({ reviewCount: null });
    const recovered = createDetailPayload({ reviewCount: 123 });
    const setupPage = createMockDetailPage(missing);
    const matchingPage = createMockDetailPage(missing);
    const changedPage = createMockDetailPageSequence([missing, missing, recovered]);
    const context = createMockContext([setupPage, matchingPage, changedPage]);
    const browser = { newContext: vi.fn(async () => context) } as unknown as Browser;
    const keyword = { ...createKeywordMonitor(), zipCode: "97201" };
    await createAmazonContext(browser, {
      locale: "en-US", acceptLanguage: "en-US", marketplace: "www.amazon.com", zipCode: keyword.zipCode
    });
    expect(applyZip).toHaveBeenCalledOnce();
    applyZip.mockClear();

    const product = createSerpProduct({ reviewCount: null });
    const matching = await collectPageProductDetailRanks(context, keyword, [product], 1, "2026-06-14", 1, new Map());
    expect(applyZip).not.toHaveBeenCalled();
    expect(matchingPage.goto).toHaveBeenCalledOnce();
    expect(matching.products[0].reviewCount).toBeNull();

    const changed = await collectPageProductDetailRanks(context, { ...keyword, zipCode: "30301" }, [product], 1, "2026-06-14", 1, new Map());
    expect(applyZip).toHaveBeenCalledExactlyOnceWith(changedPage, keyword.marketplace, "30301");
    expect(changedPage.goto).toHaveBeenCalledTimes(2);
    expect(changed.products[0].reviewCount).toBe(123);
  });

  it("keeps detail cache entries apart by delivery-ZIP scope", async () => {
    const page = createMockDetailPage(createDetailPayload({ reviewCount: 55 }));
    const context = createMockContext([page, page]);
    const cache = new Map<string, DetailRankCacheValue>();
    const product = createSerpProduct({ asin: "B0SCOPE001" });
    const keyword = createKeywordMonitor();
    const collect = (scope: "verified" | "unverified") =>
      collectPageProductDetailRanks(context, keyword, [product], 1, "2026-06-14", 1, cache, { detailCacheScope: scope });

    expect((await collect("unverified")).collectedCount).toBe(1);
    // Same delivery scope: the cached read is reused across jobs.
    expect((await collect("unverified")).collectedCount).toBe(0);
    // A job that DID apply the requested ZIP must not reuse the unverified read.
    expect((await collect("verified")).collectedCount).toBe(1);
    expect(context.newPage).toHaveBeenCalledTimes(2);
  });

  it("skips late-metric polling when the page has no review block at all", async () => {
    const unrated = createDetailPayload({ rating: null, reviewCount: null });
    const page = createMockDetailPage(unrated);
    const baseLocator = page.locator;
    page.locator = vi.fn((selector: string) => {
      const locator = baseLocator(selector);
      // Only the review-block probe finds zero matches; every other locator keeps
      // the historical mock behaviour.
      return selector.includes("#acrCustomerReviewText") ? { ...locator, count: async () => 0 } : locator;
    }) as unknown as typeof page.locator;
    const context = createMockContext([page]);
    const product = createSerpProduct({ asin: "B0NORATING", rating: null, reviewCount: null });

    const result = await collectPageProductDetailRanks(context, createKeywordMonitor(), [product], 1, "2026-06-15", 1, new Map());

    // No review DOM → the late-metric probe is skipped.
    expect(page.waitForFunction).not.toHaveBeenCalled();
    expect(result.collectedCount).toBe(1);
    expect(result.products[0]).toMatchObject({ rating: null, reviewCount: null });
  });

  it("skips a detail page whose ASIN is cooling down after failures", async () => {
    const page = createMockDetailPage(createDetailPayload({ reviewCount: 999 }));
    const context = createMockContext([page]);
    const hooks = {
      shouldSkip: vi.fn(() => "cooldown"),
      recordFailure: vi.fn(),
      recordSuccess: vi.fn()
    };
    const product = createSerpProduct({ asin: "B0COOLDOWN1", reviewCount: null });

    const result = await collectPageProductDetailRanks(
      context, createKeywordMonitor(), [product], 1, "2026-06-16", 1, new Map(), { detailRetry: hooks }
    );

    expect(hooks.shouldSkip).toHaveBeenCalledWith("B0COOLDOWN1", "amazon.com");
    expect(result.collectedCount).toBe(0);
    expect(result.products[0].reviewCount).toBeNull();
    expect(hooks.recordSuccess).not.toHaveBeenCalled();
    expect(hooks.recordFailure).not.toHaveBeenCalled();
  });

  it("records detail failures and successes for the retry memory", async () => {
    const failingPage = createMockDetailPage(createDetailPayload({}));
    failingPage.evaluate = vi.fn(async () => {
      throw new Error("detail read failed");
    }) as unknown as typeof failingPage.evaluate;
    const failingContext = createMockContext([failingPage]);
    const failureHooks = {
      shouldSkip: vi.fn(() => null),
      recordFailure: vi.fn(),
      recordSuccess: vi.fn()
    };
    await collectPageProductDetailRanks(
      failingContext, createKeywordMonitor(), [createSerpProduct({ asin: "B0FAILRETRY" })], 1, "2026-06-17", 1, new Map(),
      { detailRetry: failureHooks }
    );
    expect(failureHooks.recordFailure).toHaveBeenCalledWith("B0FAILRETRY", "amazon.com", expect.stringContaining("detail read failed"));

    const okContext = createMockContext([createMockDetailPage(createDetailPayload({ reviewCount: 7 }))]);
    const okHooks = {
      shouldSkip: vi.fn(() => null),
      recordFailure: vi.fn(),
      recordSuccess: vi.fn()
    };
    await collectPageProductDetailRanks(
      okContext, createKeywordMonitor(), [createSerpProduct({ asin: "B0OKRETRY01" })], 1, "2026-06-18", 1, new Map(),
      { detailRetry: okHooks }
    );
    expect(okHooks.recordSuccess).toHaveBeenCalledWith("B0OKRETRY01", "amazon.com");
  });

  it("drops invalid original prices that are not above the current price", async () => {
    const page = createMockDetailPage(
      createDetailPayload({
        title: "GoveeLife Smart Countertop Ice Maker",
        brand: "GoveeLife",
        currentPrice: 349.99,
        originalPrice: 209.99,
        iceType: "cube"
      })
    );
    const context = createMockContext([page]);
    const product = createBestSellerProduct({
      asin: "B0PRICE001",
      title: "GoveeLife Smart Countertop Ice Maker",
      brand: "GoveeLife",
      productUrl: "https://www.amazon.com/dp/B0PRICE001",
      currentPrice: 349.99,
      originalPrice: 209.99
    });

    const result = await collectMissingBestSellerDetails(context, createCategoryMonitor(), [product], 2, "2026-06-12", new Map());

    expect(result[0]).toMatchObject({
      currentPrice: 349.99,
      originalPrice: null
    });
  });

  it("prioritizes weak search brands when detail collection is limited", async () => {
    const page = createMockDetailPage(
      createDetailPayload({
        title: "Antarctic Star Bullet Ice Maker",
        brand: "Antarctic Star",
        currentPrice: 59.99,
        rating: 4.6,
        reviewCount: 3180,
        iceType: "bullet",
        bsrRank: 12,
        bsrCategory: "Ice Makers",
        bsrText: "Best Sellers Rank #12 in Ice Makers",
        bestsellerRanks: [{ rank: 12, category: "Ice Makers", url: null }]
      })
    );
    const context = createMockContext([page]);
    const strongBrandProduct = createSerpProduct({
      asin: "B0STRONG01",
      title: "Acme Countertop Ice Maker",
      brand: "Acme",
      productUrl: "https://www.amazon.com/dp/B0STRONG01"
    });
    const weakBrandProduct = createSerpProduct({
      asin: "B0WEAK0001",
      title: "Countertop Ice Maker Machine",
      brand: "Countertop",
      productUrl: "https://www.amazon.com/dp/B0WEAK0001"
    });

    const result = await collectPageProductDetailRanks(
      context,
      createKeywordMonitor(),
      [strongBrandProduct, weakBrandProduct],
      1,
      "2026-06-11",
      1,
      new Map()
    );

    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(page.goto).toHaveBeenCalledWith(
      "https://www.amazon.com/dp/B0WEAK0001",
      expect.objectContaining({ waitUntil: "domcontentloaded", timeout: expect.any(Number) })
    );
    expect(result.collectedCount).toBe(1);
    expect(result.products[0].brand).toBe("Acme");
    expect(result.products[1]).toMatchObject({
      asin: "B0WEAK0001",
      title: "Antarctic Star Bullet Ice Maker",
      brand: "Antarctic Star",
      rating: 4.6,
      iceType: "bullet",
      bsrRank: 12,
      bsrCategory: "Ice Makers"
    });
  });
});

describe("detail merchandising signals", () => {
  it("backfills the badge and monthly purchases into keyword and category rows", async () => {
    const payload = createDetailPayload({
      title: "Acme Nugget Ice Maker",
      brand: "Acme",
      bsrRank: 4,
      bsrCategory: "Ice Makers",
      cardBadge: "Amazon's Choice",
      boughtInPastMonth: 3000,
      sellerText: "Sold by Acme and Fulfilled by Amazon.",
      availabilityText: "In Stock",
      ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 }
    });
    const keywordContext = createMockContext([createMockDetailPage(payload)]);
    const categoryContext = createMockContext([createMockDetailPage(payload)]);
    const serpProduct = createSerpProduct({ asin: "B0MERCH001", productUrl: "https://www.amazon.com/dp/B0MERCH001" });
    const bsrProduct = createBestSellerProduct({ asin: "B0MERCH001", productUrl: "https://www.amazon.com/dp/B0MERCH001" });

    const searchResult = await collectPageProductDetailRanks(
      keywordContext, createKeywordMonitor(), [serpProduct], 1, "2026-06-12", 1, new Map()
    );
    const bestsellerResult = await collectMissingBestSellerDetails(
      categoryContext, createCategoryMonitor(), [bsrProduct], 1, "2026-06-12", new Map()
    );

    expect(searchResult.products[0]).toMatchObject({
      cardBadge: "Amazon's Choice",
      boughtInPastMonth: 3000,
      bsrRank: 4,
      sellerText: "Sold by Acme and Fulfilled by Amazon.",
      availabilityText: "In Stock",
      ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 }
    });
    // Category rows keep their list rank; only the two merchandising signals are backfilled.
    expect(bestsellerResult[0]).toMatchObject({
      cardBadge: "Amazon's Choice",
      boughtInPastMonth: 3000,
      sellerText: "Sold by Acme and Fulfilled by Amazon.",
      availabilityText: "In Stock",
      ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 }
    });
    // ...plus the provenance timestamp that makes a null badge meaningful.
    expect(bestsellerResult[0].detailCollectedAt).toEqual(expect.any(String));
  });

  it("keeps the list-card signal when the detail page does not expose it", async () => {
    const payload = createDetailPayload({ bsrRank: 9, bsrCategory: "Ice Makers" });
    const keywordContext = createMockContext([createMockDetailPage(payload)]);
    const serpProduct = createSerpProduct({
      asin: "B0MERCH002",
      productUrl: "https://www.amazon.com/dp/B0MERCH002",
      cardBadge: "Overall Pick",
      boughtInPastMonth: 1000
    });

    const result = await collectPageProductDetailRanks(
      keywordContext, createKeywordMonitor(), [serpProduct], 1, "2026-06-12", 1, new Map()
    );

    expect(result.products[0]).toMatchObject({ cardBadge: "Overall Pick", boughtInPastMonth: 1000 });
  });
});

describe("detail failure breaker", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("stops opening detail pages once consecutive reads fail, keeping every SERP row", async () => {
    vi.stubEnv("AMAZON_COLLECT_DETAIL_CONCURRENCY", "1");
    vi.stubEnv("AMAZON_COLLECT_DETAIL_FAILURE_LIMIT", "2");
    const failingPage = createMockDetailPage(createDetailPayload());
    failingPage.goto.mockRejectedValue(new Error("page.goto: Timeout 15000ms exceeded"));
    const context = createMockContext([failingPage, failingPage, failingPage, failingPage, failingPage]);
    const products = Array.from({ length: 5 }, (_, index) =>
      createSerpProduct({ asin: `B0FAIL000${index}`, productUrl: `https://www.amazon.com/dp/B0FAIL000${index}` })
    );

    const result = await collectPageProductDetailRanks(context, createKeywordMonitor(), products, 1, "2026-06-12", 5, new Map());

    // Two failures trip the breaker: the remaining three products never open a tab,
    // and every list-page row is handed back untouched.
    expect(context.newPage).toHaveBeenCalledTimes(2);
    expect(result.collectedCount).toBe(0);
    expect(result.products).toEqual(products);
  });

  it("skips detail work entirely when the job breaker already tripped", async () => {
    const context = createMockContext([createMockDetailPage(createDetailPayload())]);
    const detailBreaker = new DetailFailureBreaker(1);
    detailBreaker.recordFailure();
    const products = [createSerpProduct({ asin: "B0SKIP0001", productUrl: "https://www.amazon.com/dp/B0SKIP0001" })];

    const result = await collectPageProductDetailRanks(
      context, createKeywordMonitor(), products, 2, "2026-06-12", 1, new Map(), { detailBreaker }
    );

    expect(context.newPage).not.toHaveBeenCalled();
    expect(result.collectedCount).toBe(0);
    expect(result.products).toEqual(products);
  });
});

function createMockContext(pages: Array<ReturnType<typeof createMockDetailPage>>): BrowserContext {
  let index = 0;
  const context: BrowserContext = {
    newPage: vi.fn(async () => Object.assign(pages[index++] ?? pages[pages.length - 1], { context: () => context }))
  } as unknown as BrowserContext;
  return context;
}

function pauseDetailNavigation(page: ReturnType<typeof createMockDetailPage>): () => void {
  let resume!: () => void;
  page.goto.mockReturnValueOnce(new Promise<undefined>((resolve) => {
    resume = () => resolve(undefined);
  }));
  return resume;
}

function createMockDetailPage(detailPayload: ReturnType<typeof createDetailPayload>, storeBrand: string | null = null) {
  return {
    route: vi.fn(async () => undefined),
    on: vi.fn(),
    off: vi.fn(),
    isClosed: vi.fn(() => false),
    goto: vi.fn(async () => undefined),
    waitForSelector: vi.fn(async () => undefined),
    waitForLoadState: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
    waitForFunction: vi.fn().mockRejectedValue(new Error("Fixture late-metric wait timed out")),
    evaluate: vi.fn(async (fn: { name?: string }) => (fn?.name === "extractStorePageBrand" ? storeBrand : detailPayload)),
    locator: vi.fn(() => ({
      first: vi.fn().mockReturnThis(),
      isVisible: vi.fn(async () => true),
      waitFor: vi.fn(async () => undefined),
      innerText: vi.fn(async () => "Amazon product detail page")
    })),
    title: vi.fn(async () => "Amazon.com"),
    close: vi.fn(async () => undefined)
  };
}

function createMockDetailPageSequence(detailPayloads: Array<ReturnType<typeof createDetailPayload>>, storeBrand: string | null = null) {
  let index = 0;
  return {
    ...createMockDetailPage(detailPayloads[0], storeBrand),
    evaluate: vi.fn(async (fn: { name?: string }) => {
      if (fn?.name === "extractStorePageBrand") {
        return storeBrand;
      }
      const payload = detailPayloads[Math.min(index, detailPayloads.length - 1)];
      index += 1;
      return payload;
    })
  };
}

function createDetailPayload(
  overrides: Partial<{
    title: string | null;
    brand: string | null;
    storeUrl: string | null;
    couponText: string | null;
    dealBadge: string | null;
    currentPrice: number | null;
    originalPrice: number | null;
    currency: string | null;
    rating: number | null;
    reviewCount: number | null;
    iceType: BestSellerProductInput["iceType"];
    bsrRank: number | null;
    bsrCategory: string | null;
    bsrText: string | null;
    bestsellerRanks: Array<{ rank: number; category: string; url: string | null }>;
    cardBadge: string | null;
    boughtInPastMonth: number | null;
    sellerText: string | null;
    availabilityText: string | null;
    ratingDistribution: { fiveStar: number; fourStar: number; threeStar: number; twoStar: number; oneStar: number } | null;
  }> = {}
) {
  return {
    title: null,
    brand: null,
    storeUrl: null,
    couponText: null,
    dealBadge: null,
    currentPrice: 59.99,
    originalPrice: null,
    currency: "$",
    rating: 4.5,
    reviewCount: 1200,
    iceType: "unknown",
    bsrRank: null,
    bsrCategory: null,
    bsrText: null,
    bestsellerRanks: [],
    cardBadge: null,
    boughtInPastMonth: null,
    sellerText: null,
    availabilityText: null,
    ratingDistribution: null,
    ...overrides
  };
}

function createCategoryMonitor(): CategoryMonitor {
  return {
    id: 1,
    orgId: 1,
    name: "Ice makers",
    marketplace: "amazon.com",
    categoryUrl: "https://www.amazon.com/Best-Sellers-Home-Kitchen-Ice-Makers/zgbs/home-garden/2399939011",
    categoryPath: null,
    crawlTopN: 100,
    status: "enabled",
    createdAt: "2026-06-11T00:00:00.000Z",
    updatedAt: "2026-06-11T00:00:00.000Z",
    lastCollectedAt: null,
    todayStatus: "pending"
  };
}

function createKeywordMonitor(): KeywordMonitor {
  return {
    id: 1,
    orgId: 1,
    keyword: "ice maker",
    marketplace: "amazon.com",
    priority: "C",
    zipCode: "97201",
    language: "en_US",
    categoryTag: null,
    crawlPages: 1,
    status: "enabled",
    createdAt: "2026-06-11T00:00:00.000Z",
    updatedAt: "2026-06-11T00:00:00.000Z",
    lastCollectedAt: null,
    todayStatus: "pending"
  };
}

function createBestSellerProduct(overrides: Partial<BestSellerProductInput> = {}): BestSellerProductInput {
  return {
    rank: 1,
    asin: "B0TESTBEST1",
    title: "Acme Ice Maker",
    brand: "Acme",
    imageUrl: "",
    productUrl: "https://www.amazon.com/dp/B0TESTBEST1",
    currentPrice: 59.99,
    originalPrice: null,
    couponText: null,
    currency: "$",
    rating: 4.5,
    reviewCount: 1000,
    isPrime: true,
    dealBadge: null,
    bsrRank: 1,
    bsrCategory: "Ice Makers",
    ...overrides
  };
}

async function createVerifiedCategoryContext(page: ReturnType<typeof createMockDetailPage>): Promise<BrowserContext> {
  const context = createMockContext([createMockDetailPage(createDetailPayload()), page]);
  return createAmazonContext({ newContext: async () => context } as unknown as Browser, {
    locale: "en-US", acceptLanguage: "en-US", marketplace: "amazon.com"
  });
}

function createSerpProduct(overrides: Partial<SerpProductInput> = {}): SerpProductInput {
  return {
    asin: "B0TESTSERP1",
    title: "Acme Ice Maker",
    brand: "Acme",
    imageUrl: "",
    productUrl: "https://www.amazon.com/dp/B0TESTSERP1",
    currentPrice: 59.99,
    originalPrice: null,
    couponText: null,
    currency: "$",
    rating: 4.5,
    reviewCount: 1000,
    isSponsored: false,
    isPrime: true,
    dealBadge: null,
    deliveryText: null,
    ...overrides
  };
}

describe("category detail cache sharing", () => {
  it("shares a concurrent detail read while preserving each category card", async () => {
    const firstPage = createMockDetailPage(createDetailPayload({ currentPrice: 45, originalPrice: 70, reviewCount: 123 }));
    const secondPage = createMockDetailPage(createDetailPayload({ reviewCount: 999 }));
    const firstContext = await createVerifiedCategoryContext(firstPage);
    const secondContext = await createVerifiedCategoryContext(secondPage);
    const cache = new Map<string, BestSellerDetailCacheValue>();
    const category = createCategoryMonitor();
    const firstCard = createBestSellerProduct({ title: "First card", brand: "First brand", currentPrice: 60 });
    const secondCard = { ...firstCard, rank: 7, title: "Second card", brand: "Second brand", currentPrice: null, isPrime: false };
    const [first, second] = await Promise.all([
      collectMissingBestSellerDetails(firstContext, category, [firstCard], 1, "2026-12-02", cache),
      collectMissingBestSellerDetails(secondContext, { ...category, id: 2 }, [secondCard], 2, "2026-12-02", cache)
    ]);

    expect(firstPage.goto).toHaveBeenCalledOnce();
    expect(secondPage.goto).not.toHaveBeenCalled();
    expect(first[0]).toMatchObject({ ...firstCard, originalPrice: 70, reviewCount: 123 });
    expect(second[0]).toMatchObject({ ...secondCard, currentPrice: 45, originalPrice: 70, reviewCount: 123 });
    expect(second[0].detailCollectedAt).toBe(first[0].detailCollectedAt);
  });

  it.each(["forced refresh", "unverified delivery", "another organization", "another product option"] as const)(
    "opens an independent detail page for %s", async (scenario) => {
      const firstPage = createMockDetailPage(createDetailPayload({ reviewCount: 123 }));
      const secondPage = createMockDetailPage(createDetailPayload({ reviewCount: 456 }));
      const firstContext = await createVerifiedCategoryContext(firstPage);
      const secondContext = scenario === "unverified delivery"
        ? createMockContext([secondPage])
        : await createVerifiedCategoryContext(secondPage);
      const resume = pauseDetailNavigation(firstPage);
      const cache = new Map<string, BestSellerDetailCacheValue>();
      const category = createCategoryMonitor();
      const card = createBestSellerProduct();
      const secondCategory = { ...category, id: 2, orgId: scenario === "another organization" ? 2 : 1 };
      const secondCard = scenario === "another product option" ? { ...card, productUrl: `${card.productUrl}?th=1` } : card;
      const first = collectMissingBestSellerDetails(firstContext, category, [card], 1, "2026-12-02", cache);
      await vi.waitFor(() => expect(firstPage.goto).toHaveBeenCalledOnce());
      const second = collectMissingBestSellerDetails(secondContext, secondCategory, [secondCard], 1, "2026-12-02", cache, {
        forceRefresh: scenario === "forced refresh"
      });
      try {
        await vi.waitFor(() => expect(secondPage.goto).toHaveBeenCalledOnce());
        expect((await second)[0].reviewCount).toBe(456);
      } finally {
        resume();
        await Promise.allSettled([first, second]);
      }
    }
  );

  it.each(["owner", "waiter"] as const)("keeps the other category job running when the %s is canceled", async (canceledJob) => {
    const firstPage = createMockDetailPage(createDetailPayload({ reviewCount: 123 }));
    const secondPage = createMockDetailPage(createDetailPayload({ reviewCount: 456 }));
    const firstContext = await createVerifiedCategoryContext(firstPage);
    const secondContext = await createVerifiedCategoryContext(secondPage);
    const resume = pauseDetailNavigation(firstPage);
    const owner = new AbortController();
    const waiter = new AbortController();
    const cache = new Map<string, BestSellerDetailCacheValue>();
    const category = createCategoryMonitor();
    const card = createBestSellerProduct();
    const first = collectMissingBestSellerDetails(firstContext, category, [card], 1, "2026-12-02", cache, { signal: owner.signal });
    await vi.waitFor(() => expect(firstPage.goto).toHaveBeenCalledOnce());
    const second = collectMissingBestSellerDetails(secondContext, { ...category, id: 2 }, [card], 1, "2026-12-02", cache, { signal: waiter.signal });
    try {
      expect(secondPage.goto).not.toHaveBeenCalled();
      const canceled = canceledJob === "owner" ? first : second;
      const rejected = expect(canceled).rejects.toMatchObject({ name: "AbortError" });
      (canceledJob === "owner" ? owner : waiter).abort();
      if (canceledJob === "waiter") await rejected;
      resume();
      await rejected;
      const remaining = await (canceledJob === "owner" ? second : first);
      expect(remaining[0].reviewCount).toBe(canceledJob === "owner" ? 456 : 123);
      expect(secondPage.goto).toHaveBeenCalledTimes(canceledJob === "owner" ? 1 : 0);
    } finally {
      resume();
      await Promise.allSettled([first, second]);
    }
  });

  it("keeps different delivery variants in separate cache entries", () => {
    const base = detailCacheKey("2026-12-02", "amazon.com", "B0CACHE001");
    const portland = detailCacheKey("2026-12-02", "amazon.com", "B0CACHE001", "97201");
    const newYork = detailCacheKey("2026-12-02", "amazon.com", "B0CACHE001", "10001");
    expect(base).not.toBe(portland);
    expect(portland).not.toBe(newYork);
    expect(portland.endsWith("|97201")).toBe(true);
  });

  it("keeps entries in the shared category cache", () => {
    const cache = new Map<string, BestSellerDetailCacheValue>();
    const value = { detailCollectedAt: "2026-12-02T00:00:00.000Z" } as BestSellerDetailCacheValue;
    rememberBestSellerDetail(cache, "key-0", value);
    rememberBestSellerDetail(cache, "key-1", value);
    expect(cache.size).toBe(2);
    expect(cache.has("key-0")).toBe(true);
  });
});

describe("detail cache hit counters", () => {
  it("counts a bestseller cache reuse as a hit without opening a page", async () => {
    resetDetailCacheStats();
    const product = createBestSellerProduct({
      asin: "B0HITCACHE1",
      title: "Cached Ice Maker",
      brand: "Cached",
      productUrl: "https://www.amazon.com/dp/B0HITCACHE1"
    });
    const cache = new Map<string, BestSellerDetailCacheValue>([
      [detailCacheKey("2026-06-11", "amazon.com", product.asin), {
        title: "Cached Ice Maker",
        brand: "Cached",
        couponText: null,
        dealBadge: null,
        rating: 4.2,
        reviewCount: 120,
        iceType: null,
        currentPrice: 99,
        originalPrice: null,
        currency: "$",
        bsrRank: 10,
        bsrCategory: "Ice Makers"
      }]
    ]);
    const context = createMockContext([createMockDetailPage(createDetailPayload({}))]);

    const result = await collectMissingBestSellerDetails(
      context,
      createCategoryMonitor(),
      [product],
      1,
      "2026-06-11",
      cache,
      {}
    );

    expect(result[0]).toMatchObject({ rating: 4.2, reviewCount: 120 });
    expect(context.newPage).not.toHaveBeenCalled();
    expect(detailCacheStats().hits).toBe(1);
  });

  it("canonicalizes /sspa/click sponsored URLs and preserves non-null SERP promos", () => {
    const host = "www.amazon.com";
    const organic = "https://www.amazon.com/Acme-Ice-Maker/dp/B0SSPA0001/ref=sr_1_2?keywords=ice&qid=123";
    const sponsoredWithUrl =
      "https://www.amazon.com/sspa/click?ie=UTF8&spc=abc&url=%2FAcme-Ice-Maker%2Fdp%2FB0SSPA0001%2Fref%3Dsr_1_1_sspa%3Fkeywords%3Dice%26qid%3D123%26sp_csd%3Dxyz";
    const sponsoredBare = "https://www.amazon.com/sspa/click?ie=UTF8&spc=def";

    expect(searchDetailUrlKey(organic, "B0SSPA0001", host)).toBe("https://www.amazon.com/dp/B0SSPA0001");
    expect(searchDetailUrlKey(sponsoredWithUrl, "B0SSPA0001", host)).toBe("https://www.amazon.com/dp/B0SSPA0001");
    expect(searchDetailUrlKey(sponsoredBare, "B0SSPA0001", host)).toBe("https://www.amazon.com/dp/B0SSPA0001");

    const updated = applySearchDetailRanks(
      createSerpProduct({ couponText: "Save $10 with coupon", dealBadge: "Limited time deal" }),
      { ...createDetailPayload({ couponText: null, dealBadge: null }), detailCollectedAt: "2026-12-07T00:00:00.000Z" }
    );
    expect(updated.couponText).toBe("Save $10 with coupon");
    expect(updated.dealBadge).toBe("Limited time deal");
  });

  it("supports tenant and delivery-scope isolation in detailCacheKey and records in-flight hits", async () => {
    resetDetailCacheStats();
    const keyA = detailCacheKey("2026-12-07", "amazon.com", "B0SCOPE1", { orgId: 1, deliveryScope: "verified", deliveryVariant: "97201" });
    const keyB = detailCacheKey("2026-12-07", "amazon.com", "B0SCOPE1", { orgId: 2, deliveryScope: "verified", deliveryVariant: "97201" });
    const keyC = detailCacheKey("2026-12-07", "amazon.com", "B0SCOPE1", { orgId: 1, deliveryScope: "unverified", deliveryVariant: "97201" });
    expect(keyA).not.toBe(keyB);
    expect(keyA).not.toBe(keyC);

    const page = createMockDetailPage(createDetailPayload({ reviewCount: 77, bsrRank: 3 }));
    const resume = pauseDetailNavigation(page);
    const cache = new Map<string, DetailRankCacheValue>();
    const keyword = createKeywordMonitor();
    const product = createSerpProduct({ asin: "B0INFLIGHT" });

    const first = collectPageProductDetailRanks(createMockContext([page]), keyword, [product], 1, "2026-12-07", 1, cache);
    await vi.waitFor(() => expect(page.goto).toHaveBeenCalledOnce());
    const second = collectPageProductDetailRanks(createMockContext([page]), { ...keyword, id: 2 }, [product], 1, "2026-12-07", 1, cache);
    resume();
    await Promise.all([first, second]);

    expect(detailCacheStats().bySource.keyword).toEqual({ hits: 1, misses: 1 });
  });
});

describe("detail resilience, bounded retries, and block propagation", () => {
  it("retries once on retryable network / 503 / robot-gate-passed errors before succeeding", async () => {
    const firstFailing = createMockDetailPage(createDetailPayload({}));
    firstFailing.goto.mockRejectedValueOnce(new Error("net::ERR_HTTP2_PROTOCOL_ERROR"));
    const recovered = createMockDetailPage(createDetailPayload({ bsrRank: 11, bsrCategory: "Ice Makers", reviewCount: 50 }));
    const context = createMockContext([firstFailing, recovered]);

    const result = await collectPageProductDetailRanks(
      context,
      createKeywordMonitor(),
      [createSerpProduct({ asin: "B0NETRETRY" })],
      1,
      "2026-12-07",
      1,
      new Map()
    );

    expect(context.newPage).toHaveBeenCalledTimes(2);
    expect(result.collectedCount).toBe(1);
    expect(result.products[0].bsrRank).toBe(11);
  });

  it("propagates block, throttle, proxy exhaustion, and redirect errors in both search and category detail collection", async () => {
    const errors: Error[] = [
      new Error('Amazon blocked search collection for "ice maker" page 1. Screenshot: x.png'),
      new AmazonThrottleError("Amazon throttled detail collection (HTTP 429)", 429, 20),
      new ProxyPoolExhaustedError(),
      new MarketplaceRedirectError(
        { requestedHost: "www.amazon.com", servedHost: "www.amazon.sg", servedUrl: "https://www.amazon.sg/" },
        "detail"
      )
    ];

    for (const err of errors) {
      resetSharedDetailRequestPacer();
      const searchPage = createMockDetailPage(createDetailPayload({}));
      searchPage.goto.mockRejectedValue(err);
      const hooks = { shouldSkip: vi.fn(() => null), recordFailure: vi.fn(), recordSuccess: vi.fn() };
      const breaker = new DetailFailureBreaker(5);
      await expect(
        collectPageProductDetailRanks(
          createMockContext([searchPage]),
          createKeywordMonitor(),
          [createSerpProduct({ asin: "B0BLOCK001" })],
          1,
          "2026-12-07",
          1,
          new Map(),
          { detailBreaker: breaker, detailRetry: hooks }
        )
      ).rejects.toThrow(err.message);
      expect(hooks.recordFailure).not.toHaveBeenCalled();

      resetSharedDetailRequestPacer();
      const catPage = createMockDetailPage(createDetailPayload({}));
      catPage.goto.mockRejectedValue(err);
      await expect(
        collectBestSellerDetailBatch(
          createMockContext([catPage]),
          createCategoryMonitor(),
          [{ product: createBestSellerProduct({ asin: "B0BLOCK002" }), pageNo: 1 }],
          "2026-12-07",
          { detailRetry: hooks }
        )
      ).rejects.toThrow(err.message);
      expect(hooks.recordFailure).not.toHaveBeenCalled();
    }
  });

  it("does not feed timeouts into 24h detailRetry while still recording 404 not_found", async () => {
    const timeoutPage = createMockDetailPage(createDetailPayload({}));
    timeoutPage.goto.mockRejectedValue(new Error("page.goto: Timeout 15000ms exceeded"));
    const hooks = { shouldSkip: vi.fn(() => null), recordFailure: vi.fn(), recordSuccess: vi.fn() };
    await collectPageProductDetailRanks(
      createMockContext([timeoutPage]),
      createKeywordMonitor(),
      [createSerpProduct({ asin: "B0TIMEOUT1" })],
      1,
      "2026-12-07",
      1,
      new Map(),
      { detailRetry: hooks }
    );
    expect(hooks.recordFailure).not.toHaveBeenCalled();

    const missingPage = createMockDetailPage(createDetailPayload({}));
    missingPage.goto.mockRejectedValue(new Error("Amazon returned a missing page for detail B0MISSING1"));
    const breaker = new DetailFailureBreaker(1);
    await collectPageProductDetailRanks(
      createMockContext([missingPage]),
      createKeywordMonitor(),
      [createSerpProduct({ asin: "B0MISSING1" })],
      1,
      "2026-12-07",
      1,
      new Map(),
      { detailBreaker: breaker, detailRetry: hooks }
    );
    expect(hooks.recordFailure).toHaveBeenCalledWith("B0MISSING1", "amazon.com", expect.stringContaining("missing page"));
    expect(breaker.isTripped).toBe(false);
  });

  it("enforces maxDetailProducts ceiling even when caller passes a higher limit", async () => {
    vi.stubEnv("AMAZON_COLLECT_MAX_DETAIL_PRODUCTS", "1");
    const page = createMockDetailPage(createDetailPayload({ bsrRank: 5 }));
    const context = createMockContext([page]);
    const products = [
      createSerpProduct({ asin: "B0CAP00001", productUrl: "https://www.amazon.com/dp/B0CAP00001" }),
      createSerpProduct({ asin: "B0CAP00002", productUrl: "https://www.amazon.com/dp/B0CAP00002" })
    ];

    const result = await collectPageProductDetailRanks(context, createKeywordMonitor(), products, 1, "2026-12-07", 50, new Map());
    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(result.collectedCount).toBe(1);
  });

  it("skips detail-worker ZIP recovery when the marketplace/ZIP is already cooling down", async () => {
    const applyZip = vi.mocked(setDeliveryZipCode).mockClear().mockRejectedValueOnce(new Error("ZIP timeout"));
    const setupPage = createMockDetailPage(createDetailPayload({}));
    const detailPage = createMockDetailPage(createDetailPayload({ rating: null, reviewCount: null }));
    const context = createMockContext([setupPage, detailPage]);
    const browser = { newContext: vi.fn(async () => context) } as unknown as Browser;
    const keyword = { ...createKeywordMonitor(), zipCode: "97201" };

    const authedContext = await createAmazonContext(browser, {
      locale: "en-US",
      acceptLanguage: "en-US,en;q=0.9",
      marketplace: keyword.marketplace,
      zipCode: keyword.zipCode
    });
    expect(isDeliveryZipInCooldown(keyword.marketplace, keyword.zipCode, authedContext)).toBe(true);
    applyZip.mockClear();

    const result = await collectPageProductDetailRanks(
      authedContext,
      keyword,
      [createSerpProduct({ asin: "B0ZIPCOOL1", rating: null, reviewCount: null })],
      1,
      "2026-12-07",
      1,
      new Map()
    );
    expect(applyZip).not.toHaveBeenCalled();
    expect(detailPage.goto).toHaveBeenCalledTimes(1);
    expect(result.products[0].reviewCount).toBeNull();
  });

  it("never caches Robot Check store titles as a product brand", async () => {
    const detailPayload = createDetailPayload({
      title: "Nugget Countertop Ice Maker",
      brand: "Nugget",
      storeUrl: "https://www.amazon.com/stores/RobotStore/page/123"
    });
    const blockedStorePage = createMockDetailPage(detailPayload, "Robot Check");
    blockedStorePage.title = vi.fn().mockResolvedValueOnce("Amazon.com").mockResolvedValueOnce("Amazon.com: Robot Check");
    blockedStorePage.locator = vi.fn(() => ({
      first: vi.fn().mockReturnThis(),
      isVisible: vi.fn(async () => true),
      waitFor: vi.fn(async () => undefined),
      innerText: vi.fn(async () => "Amazon product detail page"),
      count: vi.fn(async () => 0)
    })) as unknown as typeof blockedStorePage.locator;
    const context = createMockContext([blockedStorePage]);

    await expect(
      collectPageProductDetailRanks(
        context,
        createKeywordMonitor(),
        [createSerpProduct({ asin: "B0STOREBLK", brand: "Nugget", title: "Nugget Countertop Ice Maker" })],
        1,
        "2026-12-07",
        1,
        new Map()
      )
    ).rejects.toThrow(/Amazon blocked detail collection/);
  });
});
