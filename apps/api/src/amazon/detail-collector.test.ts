import type { BestSellerProductInput, CategoryMonitor, KeywordMonitor, SerpProductInput } from "@amazon-monitor/shared";
import type { BrowserContext } from "playwright";
import { describe, expect, it, vi } from "vitest";
vi.mock("./browser.js", async () => {
  const actual = await vi.importActual<typeof import("./browser.js")>("./browser.js");
  return {
    ...actual,
    setDeliveryZipCode: vi.fn(async () => undefined)
  };
});
import { setDeliveryZipCode } from "./browser.js";
import { collectMissingBestSellerDetails, collectPageProductDetailRanks, type BestSellerDetailCacheValue, type DetailRankCacheValue } from "./detail-collector.js";
import { detailCacheKey, searchDetailCacheKey } from "./detail-collector-cache.js";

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
    const applyZip = vi.mocked(setDeliveryZipCode).mockClear();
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

    expect(results.map((result) => result.products[0].reviewCount)).toEqual([123, 123, 123, 123]);
    for (const page of pages) expect(page.goto).toHaveBeenCalledTimes(2);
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

    const results = await Promise.all(products.map((product) =>
      collectPageProductDetailRanks(context, createKeywordMonitor(), [product], 1, "2026-06-12", 1, new Map())
    ));

    expect(applyZip).toHaveBeenCalledTimes(2);
    expect(results.map((result) => result.products[0].reviewCount)).toEqual([null, 123]);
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
    goto: vi.fn(async () => undefined),
    waitForSelector: vi.fn(async () => undefined),
    waitForLoadState: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
    waitForFunction: vi.fn().mockRejectedValue(new Error("Fixture late-metric wait timed out")),
    evaluate: vi.fn(async (fn: { name?: string }) => (fn?.name === "extractStorePageBrand" ? storeBrand : detailPayload)),
    locator: vi.fn(() => ({
      first: vi.fn().mockReturnThis(),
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
    ...overrides
  };
}

function createCategoryMonitor(): CategoryMonitor {
  return {
    id: 1,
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
