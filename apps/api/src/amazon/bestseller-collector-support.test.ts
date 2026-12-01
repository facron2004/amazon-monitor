import { describe, expect, it, vi } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright";
import type { BestSellerProductInput, CategoryMonitor } from "@amazon-monitor/shared";

vi.mock("./page-guards.js", () => ({
  assertCategoryNotBlocked: vi.fn(async () => undefined)
}));
vi.mock("./context.js", async () => {
  const actual = await vi.importActual<typeof import("./context.js")>("./context.js");
  return { ...actual, createAmazonContext: vi.fn() };
});

import { createAmazonContext } from "./context.js";
import { assertCategoryNotBlocked } from "./page-guards.js";
import { createBestSellerContext, extractBestSellerCardsWithScroll, shouldRecoverCriticalMetrics } from "./bestseller-collector-support.js";

describe("bestseller collector support", () => {
  it("sets the site currency preference for US and European Best Sellers", async () => {
    const context = { addCookies: vi.fn(async () => undefined) };
    const browser = {} as Browser;
    vi.mocked(createAmazonContext).mockResolvedValue(context as unknown as BrowserContext);

    await createBestSellerContext(browser, "amazon.com");
    expect(context.addCookies).toHaveBeenCalledWith([{ name: "i18n-prefs", value: "USD", domain: ".amazon.com", path: "/" }]);

    await createBestSellerContext(browser, "amazon.de");
    expect(context.addCookies).toHaveBeenLastCalledWith([{ name: "i18n-prefs", value: "EUR", domain: ".amazon.de", path: "/" }]);

    await createBestSellerContext(browser, "amazon.ca");
    expect(context.addCookies).toHaveBeenLastCalledWith([{ name: "i18n-prefs", value: "CAD", domain: ".amazon.ca", path: "/" }]);
    expect(context.addCookies).toHaveBeenCalledTimes(3);
  });

  it("scrolls and retries extraction when the current page is still short", async () => {
    const shortProducts = [createBestSellerProduct({ rank: 1, asin: "B0SHORT001" })];
    const fullProducts = [createBestSellerProduct({ rank: 1, asin: "B0SHORT001" }), createBestSellerProduct({ rank: 2, asin: "B0SHORT002" })];
    const page = createMockBestSellerPage([shortProducts, fullProducts]);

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
    const laterRank = createBestSellerProduct({ rank: 5, asin: "B0SHORT005" });
    const page = createMockBestSellerPage([
      [duplicate, newProduct, laterRank],
      [duplicate, newProduct, lazyProduct, laterRank]
    ]);
    const category = { ...createCategoryMonitor(), crawlTopN: 4 };

    const result = await extractBestSellerCardsWithScroll(page as unknown as Page, category, 2, "2026-06-14", 2, new Set([duplicate.asin]));

    expect(result).toEqual([newProduct, lazyProduct]);
    expect(page.mouse.wheel).toHaveBeenCalledOnce();
  });

  it("returns the available new ranks when a short page settles with duplicates", async () => {
    const duplicate = createBestSellerProduct({ rank: 2, asin: "B0SHORT002" });
    const newProduct = createBestSellerProduct({ rank: 3, asin: "B0SHORT003" });
    const page = createMockBestSellerPage([[duplicate, newProduct]]);

    const result = await extractBestSellerCardsWithScroll(page as unknown as Page, createCategoryMonitor(), 2, "2026-06-14", 2, new Set([duplicate.asin]));

    expect(result).toEqual([newProduct]);
    expect(page.mouse.wheel).toHaveBeenCalledOnce();
  });

  it("only marks products with a URL and missing critical metrics for recovery", () => {
    expect(shouldRecoverCriticalMetrics(createBestSellerProduct({ productUrl: "https://www.amazon.com/dp/B0A", rating: null }))).toBe(true);
    expect(shouldRecoverCriticalMetrics(createBestSellerProduct({ productUrl: "https://www.amazon.com/dp/B0B", reviewCount: null }))).toBe(true);
    expect(shouldRecoverCriticalMetrics(createBestSellerProduct({ productUrl: null, rating: null, reviewCount: null }))).toBe(false);
    expect(shouldRecoverCriticalMetrics(createBestSellerProduct({ productUrl: "https://www.amazon.com/dp/B0C", rating: 4.5, reviewCount: 1200 }))).toBe(false);
  });
});

function createMockBestSellerPage(sequences: BestSellerProductInput[][]) {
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
