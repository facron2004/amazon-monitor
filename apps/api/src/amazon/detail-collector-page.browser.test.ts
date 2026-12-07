import { chromium } from "playwright";
import type { BestSellerProductInput, CategoryMonitor } from "@amazon-monitor/shared";
import { expect, it, vi } from "vitest";
import { createAmazonContext } from "./context.js";
import { collectMissingBestSellerDetails, type BestSellerDetailCacheValue } from "./detail-collector.js";
import { readDetailWithRetry, resolveBrandFromStorePage } from "./detail-collector-page.js";
import { extractProductDetailRanks } from "./parsers/product-detail-parser.js";

vi.mock("./browser.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./browser.js")>(),
  setDeliveryZipCode: vi.fn(async () => undefined)
}));

it("opens one detail document per shared product across Chromium category contexts", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--host-resolver-rules=MAP * ~NOTFOUND"] });
  const date = "2026-12-07";
  const category: CategoryMonitor = {
    id: 1, orgId: 1, name: "Fixture", marketplace: "amazon.com", categoryUrl: "https://www.amazon.com/zgbs/fixture",
    categoryPath: null, crawlTopN: 3, status: "enabled", createdAt: date, updatedAt: date,
    lastCollectedAt: null, todayStatus: "pending"
  };
  const products: BestSellerProductInput[] = ["B000000001", "B000000002", "B000000003"].map((asin, index) => ({
    asin, rank: index + 1, title: "First list title", brand: "FixtureBrand", imageUrl: "", productUrl: `https://www.amazon.com/dp/${asin}`,
    currentPrice: 119.99, originalPrice: null, couponText: null, currency: "$", rating: null, reviewCount: null, isPrime: true,
    dealBadge: null, bsrRank: null, bsrCategory: null
  }));
  const otherProducts = products.map((product) => ({ ...product, rank: product.rank + 10, currentPrice: null, isPrime: false }));
  let navigations = 0;
  vi.stubEnv("AMAZON_COLLECT_DETAIL_CONCURRENCY", "3");
  vi.stubEnv("AMAZON_COLLECT_DETAIL_CACHE_ITEMS", "100");
  vi.stubEnv("AMAZON_COLLECT_MAX_DETAIL_PRODUCTS", "3");
  vi.stubEnv("AMAZON_BESTSELLER_DETAIL_TOP_N", "3");
  vi.stubEnv("AMAZON_COLLECT_BLOCK_RESOURCES", "false");
  try {
    const contextOptions = { locale: "en-US", acceptLanguage: "en-US", marketplace: category.marketplace };
    const [owner, waiter] = await Promise.all([createAmazonContext(browser, contextOptions), createAmazonContext(browser, contextOptions)]);
    await Promise.all([owner, waiter].map((context) => context.route("**/*", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (!request.isNavigationRequest() || url.origin !== "https://www.amazon.com" || !url.pathname.startsWith("/dp/")) return route.abort();
      navigations += 1;
      return route.fulfill({ contentType: "text/html", body: `
        <h1 id="productTitle">Fixture Detail</h1>
        <span id="priceblock_ourprice">$129.99</span>
        <span id="acrPopover" title="4.6 out of 5 stars"></span>
        <span id="acrCustomerReviewText">2,345 ratings</span>
      ` });
    })));
    async function readBoth(forceRefresh: boolean) {
      const cache = new Map<string, BestSellerDetailCacheValue>();
      return Promise.all([
        collectMissingBestSellerDetails(owner, category, products, 1, date, cache),
        collectMissingBestSellerDetails(waiter, { ...category, id: 2 }, otherProducts, 2, date, cache, { forceRefresh })
      ]);
    }

    const independent = await readBoth(true);
    expect(navigations).toBe(6);
    navigations = 0;
    const shared = await readBoth(false);
    expect(navigations).toBe(3);
    const withoutTimestamps = (lists: BestSellerProductInput[][]) => lists.map((list) => list.map(({ detailCollectedAt: _time, ...product }) => product));
    expect(withoutTimestamps(shared)).toEqual(withoutTimestamps(independent));
    expect(shared[1].map(({ rank, currentPrice, reviewCount }) => ({ rank, currentPrice, reviewCount }))).toEqual(
      [11, 12, 13].map((rank) => ({ rank, currentPrice: 129.99, reviewCount: 2345 }))
    );
  } finally {
    await browser.close();
    vi.unstubAllEnvs();
  }
}, 20_000);

it("skips unrelated rank nodes but keeps hidden and rendered rank fallbacks", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div id="unrelated">Other appliances</div>
      <h1 id="productTitle">Fixture Ice Maker</h1>
      <p>500+ bought in past month</p>
      <p>Date First Available June 21, 2024</p>
    `);
    await page.evaluate(() => {
      const unrelated = document.getElementById("unrelated")!;
      Object.defineProperty(unrelated, "innerText", { get() { throw new Error("Unexpected rank scan"); } });
    });
    await expect(page.evaluate(extractProductDetailRanks)).resolves.toMatchObject({
      bsrRank: null, bsrText: null, bestsellerRanks: [], boughtInPastMonth: 500, dateFirstAvailable: "2024-06-21"
    });

    for (const rankMarkup of [
      "<div hidden>Best Sellers Rank #7 in Ice Makers</div>",
      "<div>Best <span hidden>ignore this</span>Sellers <b>Rank</b> #7 in Ice Makers</div>",
      "<span>Best Sellers Rank #7 in Ice Makers</span>"
    ]) {
      await page.setContent(rankMarkup);
      await expect(page.evaluate(extractProductDetailRanks)).resolves.toMatchObject({
        bsrRank: 7, bsrCategory: "Ice Makers", bsrText: "Best Sellers Rank #7 in Ice Makers"
      });
    }
  } finally {
    await browser.close();
  }
}, 15000);

it.each([
  { mode: "dom", rating: 4.6, reviewCount: 2345 },
  { mode: "partial", rating: 4.4, reviewCount: 2345 },
  { mode: "embedded", rating: 4.7, reviewCount: 876 },
  { mode: "hidden", rating: 4.6, reviewCount: 2345 }
])("reads late metrics from a $mode detail page", async ({ mode, rating, reviewCount }) => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const poll = vi.spyOn(page, "waitForFunction");
    await page.setContent(`
      <h1 id="productTitle">Fixture Ice Maker</h1>
      <span id="priceblock_ourprice">$129.99</span>
      <span id="acrPopover" title="${mode === "partial" ? "4.4 out of 5 stars" : "Loading rating"}"></span>
      <span id="acrCustomerReviewText" ${mode === "hidden" ? "hidden" : ""}>Loading reviews</span>
      <div id="couponFeatureDiv">Save $10 with coupon</div>
      <div id="SalesRank">Best Sellers Rank #7 in Ice Makers</div>
    `);
    await page.evaluate((fixtureMode) => {
      const rating = document.getElementById("acrPopover");
      const count = document.getElementById("acrCustomerReviewText");
      if (fixtureMode === "partial") setTimeout(() => rating?.remove(), 200);
      if (fixtureMode === "dom" || fixtureMode === "hidden") {
        setTimeout(() => rating?.setAttribute("title", "4,6 von 5 Sternen"), 200);
      }
      setTimeout(() => {
        if (fixtureMode === "embedded") {
          const payload = document.createElement("div");
          payload.dataset.state = JSON.stringify({ averageCustomerReviews: { reviewCount: 876, value: 4.7 } });
          document.body.append(payload);
        } else {
          count?.setAttribute("aria-label", "2,345 ratings");
        }
        document.getElementById("couponFeatureDiv")?.remove();
      }, fixtureMode === "hidden" ? 1500 : 450);
    }, mode);

    await expect(readDetailWithRetry(page)).resolves.toMatchObject({
      rating,
      reviewCount,
      currentPrice: 129.99,
      bsrRank: 7,
      couponText: null
    });
    if (mode === "hidden") {
      expect(poll).toHaveBeenCalledWith(expect.any(Function), expect.anything(), expect.objectContaining({ timeout: 3200 }));
    }
  } finally {
    await browser.close();
  }
}, 15000);

it("shares a storefront navigation across concurrent products in the same context", async () => {
  const browser = await chromium.launch({ headless: true });
  const storeUrl = "https://www.amazon.com/stores/FixtureBrand";
  try {
    const context = await browser.newContext();
    let requests = 0;
    await context.route(storeUrl, async (route) => {
      requests += 1;
      await route.fulfill({ contentType: "text/html", body: "<main><h1>FixtureBrand Store</h1></main>" });
    });
    const pages = await Promise.all([context.newPage(), context.newPage(), context.newPage()]);

    await expect(Promise.all(pages.map((page) => resolveBrandFromStorePage(page, storeUrl, null, "Ice maker"))))
      .resolves.toEqual(["FixtureBrand", "FixtureBrand", "FixtureBrand"]);
    await expect(resolveBrandFromStorePage(pages[1], storeUrl, "Ice Maker", "Ice maker")).resolves.toBe("FixtureBrand");
    expect(requests).toBe(1);
  } finally {
    await browser.close();
  }
}, 15000);

it("lets the next product retry a failed shared storefront request", async () => {
  const browser = await chromium.launch({ headless: true });
  const storeUrl = "https://www.amazon.com/stores/RetryBrand";
  try {
    const context = await browser.newContext();
    let requests = 0;
    await context.route(storeUrl, async (route) => {
      requests += 1;
      if (requests === 1) {
        await route.abort();
      } else {
        await route.fulfill({ contentType: "text/html", body: "<main><h1>RetryBrand Store</h1></main>" });
      }
    });
    const [first, second] = await Promise.all([context.newPage(), context.newPage()]);

    await expect(Promise.all([
      resolveBrandFromStorePage(first, storeUrl, null, "Ice maker"),
      resolveBrandFromStorePage(second, storeUrl, "Ice Maker", "Ice maker")
    ])).resolves.toEqual([null, "Ice Maker"]);
    expect(requests).toBe(1);
    await expect(resolveBrandFromStorePage(second, storeUrl, null, "Ice maker")).resolves.toBe("RetryBrand");
    expect(requests).toBe(2);
  } finally {
    await browser.close();
  }
}, 15000);
