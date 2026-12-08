import { describe, expect, it, vi } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright";
import type { BestSellerProductInput, CategoryMonitor } from "@amazon-monitor/shared";

vi.mock("./browser.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./browser.js")>(),
  launchAmazonBrowser: vi.fn(),
  acquireAmazonBrowser: vi.fn(),
  getBrowserProxyUrl: vi.fn(() => null),
  reportBrowserProxyFailure: vi.fn(),
  reportBrowserProxySuccess: vi.fn()
}));
vi.mock("./page-guards.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./page-guards.js")>(),
  assertCategoryNotBlocked: vi.fn(async () => undefined)
}));
vi.mock("./context.js", async () => {
  const actual = await vi.importActual<typeof import("./context.js")>("./context.js");
  return { ...actual, createAmazonContext: vi.fn() };
});

import { createAmazonContext } from "./context.js";
import { acquireAmazonBrowser, getBrowserProxyUrl, launchAmazonBrowser } from "./browser.js";
import { DETAIL_PAGE_BUDGET_MS, SCROLL_PASS_BUDGET_MS } from "./deadline.js";
import type { BestSellerCardCounts } from "./parsers/bestseller-card-parser.js";
import { DetailFailureBreaker } from "./detail-failure-breaker.js";
import { assertCategoryNotBlocked } from "./page-guards.js";
import { createBestSellerContext, extractBestSellerCardsWithScroll, recoverMissingCriticalMetricsInFreshContext, shouldRecoverCriticalMetrics } from "./bestseller-collector-support.js";

describe("bestseller collector support", () => {
  it("sets the site currency preference for US and European Best Sellers", async () => {
    const context = { addCookies: vi.fn(async () => undefined) };
    const browser = {} as Browser;
    vi.mocked(createAmazonContext).mockResolvedValue(context as unknown as BrowserContext);

    await createBestSellerContext(browser, "amazon.com");
    expect(createAmazonContext).toHaveBeenCalledWith(
      browser,
      expect.objectContaining({
        locale: "en-US",
        acceptLanguage: "en-US,en;q=0.9",
        marketplace: "amazon.com",
        initialCookies: [{ name: "i18n-prefs", value: "USD", domain: ".amazon.com", path: "/" }]
      })
    );
    expect(context.addCookies).toHaveBeenCalledWith([{ name: "i18n-prefs", value: "USD", domain: ".amazon.com", path: "/" }]);

    await createBestSellerContext(browser, "amazon.de");
    expect(createAmazonContext).toHaveBeenLastCalledWith(
      browser,
      expect.objectContaining({
        locale: "de-DE",
        acceptLanguage: "de-DE,de;q=0.9,en;q=0.8",
        marketplace: "amazon.de",
        initialCookies: [{ name: "i18n-prefs", value: "EUR", domain: ".amazon.de", path: "/" }]
      })
    );
    expect(context.addCookies).toHaveBeenLastCalledWith([{ name: "i18n-prefs", value: "EUR", domain: ".amazon.de", path: "/" }]);

    await createBestSellerContext(browser, "amazon.ca");
    expect(createAmazonContext).toHaveBeenLastCalledWith(
      browser,
      expect.objectContaining({
        locale: "en-CA",
        acceptLanguage: "en-CA,en;q=0.9",
        marketplace: "amazon.ca",
        initialCookies: [{ name: "i18n-prefs", value: "CAD", domain: ".amazon.ca", path: "/" }]
      })
    );
    expect(context.addCookies).toHaveBeenLastCalledWith([{ name: "i18n-prefs", value: "CAD", domain: ".amazon.ca", path: "/" }]);
    expect(context.addCookies).toHaveBeenCalledTimes(3);
  });

  it("scrolls and retries extraction when the current page is still short", async () => {
    const fullProducts = [createBestSellerProduct({ rank: 1, asin: "B0SHORT001" }), createBestSellerProduct({ rank: 2, asin: "B0SHORT002" })];
    const page = createMockBestSellerPage([{ inRange: 1, unseen: 1 }, fullProducts]);

    const result = await extractBestSellerCardsWithScroll(page as unknown as Page, createCategoryMonitor(), 1, "2026-06-14", 2, new Set());

    expect(result).toEqual(fullProducts);
    expect(page.waitForTimeout).toHaveBeenCalledTimes(1);
    expect(page.mouse.wheel).toHaveBeenCalledTimes(1);
    expect(vi.mocked(assertCategoryNotBlocked)).toHaveBeenCalledTimes(1);
  });

  it("scrolls past a duplicate from the previous page to collect new eligible ranks", async () => {
    const duplicate = createBestSellerProduct({ rank: 2, asin: "B0SHORT002" });
    const newProduct = createBestSellerProduct({ rank: 3, asin: "B0SHORT003" });
    const lazyProduct = createBestSellerProduct({ rank: 4, asin: "B0SHORT004" });
    const page = createMockBestSellerPage([
      { inRange: 2, unseen: 1 },
      [newProduct, lazyProduct]
    ]);
    const category = { ...createCategoryMonitor(), crawlTopN: 4 };

    const result = await extractBestSellerCardsWithScroll(page as unknown as Page, category, 2, "2026-06-14", 2, new Set([duplicate.asin]));

    expect(result).toEqual([newProduct, lazyProduct]);
    expect(page.mouse.wheel).toHaveBeenCalledOnce();
    expect(page.evaluate).toHaveBeenNthCalledWith(1, expect.any(Function), expect.objectContaining({
      probe: expect.objectContaining({ topN: 4, seenAsins: [duplicate.asin], expectedOnPage: 2 })
    }));
  });

  it("returns the available new ranks when a short page settles with duplicates", async () => {
    const duplicate = createBestSellerProduct({ rank: 2, asin: "B0SHORT002" });
    const newProduct = createBestSellerProduct({ rank: 3, asin: "B0SHORT003" });
    const page = createMockBestSellerPage([{ inRange: 2, unseen: 1 }, [newProduct]]);

    const result = await extractBestSellerCardsWithScroll(page as unknown as Page, createCategoryMonitor(), 2, "2026-06-14", 2, new Set([duplicate.asin]));

    expect(result).toEqual([newProduct]);
    expect(page.mouse.wheel).toHaveBeenCalledOnce();
  });

  it("reads the current cards when the remaining budget prevents another scroll", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const deadlineAt = Date.now() + SCROLL_PASS_BUDGET_MS + 100;
      const products = [createBestSellerProduct(), createBestSellerProduct({ rank: 2, asin: "B0TESTBEST2" })];
      const page = createMockBestSellerPage([{ inRange: 1, unseen: 1 }, products]);
      page.waitForTimeout.mockImplementationOnce(async () => vi.setSystemTime(deadlineAt - SCROLL_PASS_BUDGET_MS));

      const result = await extractBestSellerCardsWithScroll(page as unknown as Page, createCategoryMonitor(), 1, "2026-06-14", 3, new Set(), { deadlineAt });

      expect(result).toEqual(products);
      expect(page.mouse.wheel).toHaveBeenCalledOnce();
      expect(page.evaluate).toHaveBeenLastCalledWith(expect.any(Function), expect.objectContaining({
        probe: expect.objectContaining({ finalPass: true })
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("only marks products with a URL and missing critical metrics for recovery", () => {
    expect(shouldRecoverCriticalMetrics(createBestSellerProduct({ productUrl: "https://www.amazon.com/dp/B0A", rating: null }))).toBe(true);
    expect(shouldRecoverCriticalMetrics(createBestSellerProduct({ productUrl: "https://www.amazon.com/dp/B0B", reviewCount: null }))).toBe(true);
    expect(shouldRecoverCriticalMetrics(createBestSellerProduct({ productUrl: null, rating: null, reviewCount: null }))).toBe(false);
    expect(shouldRecoverCriticalMetrics(createBestSellerProduct({ productUrl: "https://www.amazon.com/dp/B0C", rating: 4.5, reviewCount: 1200 }))).toBe(false);
  });

  it.each(["insufficient time", "tripped breaker"])("skips allocating a recovery browser with %s", async (reason) => {
    const launch = vi.mocked(launchAmazonBrowser).mockClear();
    const close = vi.fn(async () => undefined);
    launch.mockResolvedValue({ close } as unknown as Browser);
    const createContext = vi.mocked(createAmazonContext).mockClear().mockResolvedValue({
      addCookies: vi.fn(async () => undefined),
      close
    } as unknown as BrowserContext);
    const detailBreaker = new DetailFailureBreaker(1);
    if (reason === "tripped breaker") detailBreaker.recordFailure();
    const deadlineAt = reason === "insufficient time" ? Date.now() + DETAIL_PAGE_BUDGET_MS - 1 : undefined;
    const products = [createBestSellerProduct({ reviewCount: null })];
    const pages = [{ pageNo: 1, products }];

    await recoverMissingCriticalMetricsInFreshContext(createCategoryMonitor(), pages, "2026-06-14", undefined, {
      detailBreaker, deadlineAt
    });

    expect(launch).not.toHaveBeenCalled();
    expect(createContext).not.toHaveBeenCalled();
    expect(pages[0].products).toBe(products);
  });

  it("skips ZIP setup and closes its own browser when startup uses the recovery budget", async () => {
    vi.useFakeTimers();
    try {
      const deadlineAt = Date.now() + DETAIL_PAGE_BUDGET_MS + 100;
      const close = vi.fn(async () => undefined);
      vi.mocked(launchAmazonBrowser).mockImplementationOnce(async () => {
        vi.setSystemTime(deadlineAt - DETAIL_PAGE_BUDGET_MS);
        return { close } as unknown as Browser;
      });
      const createContext = vi.mocked(createAmazonContext).mockClear();
      const products = [createBestSellerProduct({ reviewCount: null })];
      const pages = [{ pageNo: 1, products }];

      await recoverMissingCriticalMetricsInFreshContext(createCategoryMonitor(), pages, "2026-06-14", undefined, { deadlineAt });

      expect(createContext).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledOnce();
      expect(pages[0].products).toBe(products);
    } finally {
      vi.useRealTimers();
    }
  });

  it("acquires a fresh browser lease during recovery when proxies are active and populates detailCache", async () => {
    vi.stubEnv("AMAZON_DETAIL_MIN_REQUEST_INTERVAL_MS", "0");
    vi.stubEnv("AMAZON_DETAIL_JITTER_MS", "0");
    const release = vi.fn();
    const recoveryPage = {
      route: vi.fn(async () => undefined),
      on: vi.fn(),
      off: vi.fn(),
      isClosed: vi.fn(() => false),
      goto: vi.fn(async () => undefined),
      waitForLoadState: vi.fn(async () => undefined),
      waitForTimeout: vi.fn(async () => undefined),
      waitForFunction: vi.fn().mockRejectedValue(new Error("none")),
      evaluate: vi.fn(async () => ({
        title: "Recovered Ice Maker",
        brand: "Acme",
        storeUrl: null,
        couponText: null,
        dealBadge: null,
        currentPrice: 59.99,
        originalPrice: null,
        currency: "$",
        rating: 4.7,
        reviewCount: 320,
        iceType: "nugget",
        bsrRank: 2,
        bsrCategory: "Ice Makers",
        bsrText: "Best Sellers Rank #2 in Ice Makers",
        bestsellerRanks: [],
        cardBadge: null,
        boughtInPastMonth: null,
        sellerText: null,
        availabilityText: null,
        ratingDistribution: null,
        hasAplusContent: false,
        hasVideo: false,
        hasBrandStory: false,
        dateFirstAvailable: null
      })),
      locator: vi.fn(() => ({
        first: vi.fn().mockReturnThis(),
        isVisible: vi.fn(async () => true),
        innerText: vi.fn(async () => "Recovered"),
        count: vi.fn(async () => 0)
      })),
      title: vi.fn(async () => "Amazon.com"),
      close: vi.fn(async () => undefined)
    };
    const recoveryContext = {
      addCookies: vi.fn(async () => undefined),
      newPage: vi.fn(async () => recoveryPage),
      close: vi.fn(async () => undefined)
    } as unknown as BrowserContext;
    const recoveryBrowser = { isConnected: () => true } as unknown as Browser;
    const sharedBrowser = { isConnected: () => true } as unknown as Browser;
    vi.mocked(getBrowserProxyUrl).mockImplementation((b) => (b === sharedBrowser ? "http://proxy.local:8080" : null));
    vi.mocked(acquireAmazonBrowser).mockResolvedValueOnce({ browser: recoveryBrowser, release });
    vi.mocked(createAmazonContext).mockResolvedValueOnce(recoveryContext);

    const pages = [{ pageNo: 1, products: [createBestSellerProduct({ reviewCount: null })] }];
    const detailCache = new Map();
    await recoverMissingCriticalMetricsInFreshContext(createCategoryMonitor(), pages, "2026-12-07", sharedBrowser, {}, detailCache);

    expect(acquireAmazonBrowser).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(pages[0].products[0]).toMatchObject({ rating: 4.7, reviewCount: 320 });
    expect(detailCache.size).toBe(1);
    vi.unstubAllEnvs();
  });
});

function createMockBestSellerPage(sequences: Array<BestSellerCardCounts | BestSellerProductInput[]>) {
  let sequenceIndex = 0;
  return {
    evaluate: vi.fn(async (_fn: unknown, arg?: Record<string, unknown>) => {
      if (arg && "categoryName" in arg) {
        const index = Math.min(sequenceIndex, sequences.length - 1);
        sequenceIndex += 1;
        return sequences[index];
      }
      return undefined;
    }),
    waitForTimeout: vi.fn(async () => undefined),
    mouse: {
      wheel: vi.fn(async () => undefined)
    }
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
    createdAt: "2026-06-14T00:00:00.000Z",
    updatedAt: "2026-06-14T00:00:00.000Z",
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
