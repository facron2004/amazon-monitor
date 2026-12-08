import { chromium, type Browser } from "playwright";
import { afterEach, expect, it, vi } from "vitest";
import type { CategoryMonitor, KeywordMonitor } from "@amazon-monitor/shared";
import { acquireAmazonBrowser, setDeliveryZipCode } from "./browser.js";
import { PlaywrightAmazonBestSellerCollector } from "./bestseller-collector.js";
import { recoverMissingCriticalMetricsInFreshContext } from "./bestseller-collector-support.js";
import { LIST_PAGE_BUDGET_MS } from "./deadline.js";
import { PlaywrightAmazonReviewCollector } from "./review-collector.js";
import { resetSharedReviewRequestPacer } from "./review-rate-limiter.js";
import { PlaywrightAmazonSearchCollector } from "./search-collector.js";

vi.mock("./browser.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./browser.js")>(),
  acquireAmazonBrowser: vi.fn(),
  setDeliveryZipCode: vi.fn(async () => undefined)
}));

afterEach(() => vi.unstubAllEnvs());

const date = "2026-06-14";
const common = {
  id: 1,
  orgId: 1,
  marketplace: "amazon.com",
  status: "enabled",
  createdAt: date,
  updatedAt: date,
  lastCollectedAt: null,
  todayStatus: "pending"
} as const;
const keyword: KeywordMonitor = {
  ...common, keyword: "ice maker", priority: "C", zipCode: "97201",
  language: "en_US", categoryTag: null, crawlPages: 1
};
const category: CategoryMonitor = {
  ...common, name: "Ice makers", categoryPath: null, crawlTopN: 1,
  categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/appliances/123"
};

it("skips both main collectors before borrowing a browser with insufficient list budget", async () => {
  const acquire = vi.mocked(acquireAmazonBrowser).mockClear().mockRejectedValue(new Error("Unexpected browser acquisition"));
  const zip = vi.mocked(setDeliveryZipCode).mockClear();
  const onPhaseStats = vi.fn();
  const options = { deadlineAt: Date.now() + LIST_PAGE_BUDGET_MS - 1, onPhaseStats };
  const search = new PlaywrightAmazonSearchCollector();
  const bestSeller = new PlaywrightAmazonBestSellerCollector();

  await expect(search.collect(keyword, date, options)).resolves.toEqual([]);
  await expect(bestSeller.collect(category, date, options)).resolves.toEqual([]);
  expect(acquire).not.toHaveBeenCalled();
  expect(zip).not.toHaveBeenCalled();
  const empty = { pageCount: 0, cardCount: 0, detailCount: 0, listMs: 0, detailMs: 0 };
  expect(onPhaseStats.mock.calls).toEqual([[empty], [empty]]);

  const cancelled = { ...options, signal: AbortSignal.abort() };
  await expect(search.collect(keyword, date, cancelled)).rejects.toMatchObject({ name: "AbortError" });
  await expect(bestSeller.collect(category, date, cancelled)).rejects.toMatchObject({ name: "AbortError" });
  expect(acquire).not.toHaveBeenCalled();
  expect(onPhaseStats).toHaveBeenCalledTimes(2);
});

it("releases the browser lease without creating a context if the list budget runs out during startup", async () => {
  const newContext = vi.fn().mockRejectedValue(new Error("Unexpected context creation"));
  const release = vi.fn();
  const onPhaseStats = vi.fn();
  const options = { deadlineAt: Date.now() + 2 * LIST_PAGE_BUDGET_MS, onPhaseStats };
  vi.mocked(acquireAmazonBrowser).mockImplementationOnce(async () => {
    options.deadlineAt = 0;
    return { browser: { newContext } as unknown as Browser, release };
  });

  await expect(new PlaywrightAmazonSearchCollector().collect(keyword, date, options)).resolves.toEqual([]);
  expect(newContext).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(onPhaseStats).toHaveBeenCalledExactlyOnceWith({ pageCount: 0, cardCount: 0, detailCount: 0, listMs: 0, detailMs: 0 });
});

it("releases contexts after keyword, category and borrowed recovery jobs", async () => {
  const browser = await chromium.launch({ headless: true });
  const release = vi.fn();
  vi.mocked(acquireAmazonBrowser).mockResolvedValue({ browser, release });
  try {
    const search = new PlaywrightAmazonSearchCollector();
    const bestSeller = new PlaywrightAmazonBestSellerCollector();
    const expiresDuringZip = () => {
      const options = { deadlineAt: Date.now() + 2 * LIST_PAGE_BUDGET_MS };
      vi.mocked(setDeliveryZipCode).mockImplementationOnce(async () => { options.deadlineAt = 0; });
      return options;
    };
    const contextCounts: number[] = [];
    for (let job = 0; job < 3; job++) {
      await expect(search.collect(keyword, date, expiresDuringZip())).resolves.toEqual([]);
      contextCounts.push(browser.contexts().length);
      await expect(bestSeller.collect(category, date, expiresDuringZip())).resolves.toEqual([]);
      contextCounts.push(browser.contexts().length);
    }
    const productUrl = "https://www.amazon.com/dp/B0FIXTURE1";
    vi.stubEnv("AMAZON_COLLECT_BLOCK_RESOURCES", "false");
    const zip = vi.mocked(setDeliveryZipCode).mockClear().mockImplementationOnce(async (page) => {
      await page.context().route("**/*", (route) => route.request().url() === productUrl
        ? route.fulfill({
          contentType: "text/html",
          body: '<h1 id="productTitle">Ice maker</h1><span id="acrPopover" title="4.5 out of 5 stars"></span><span id="acrCustomerReviewText">123 ratings</span>'
        })
        : route.abort());
    });
    const recoveryPages = [{
      pageNo: 1,
      products: [{
        rank: 1, asin: "B0FIXTURE1", title: "Ice maker", brand: null, imageUrl: "",
        productUrl, currentPrice: 50, couponText: null,
        currency: "$", rating: null, reviewCount: null, isPrime: false, dealBadge: null
      }]
    }];
    await recoverMissingCriticalMetricsInFreshContext(category, recoveryPages, date, browser);
    expect(recoveryPages[0].products[0]).toMatchObject({ rating: 4.5, reviewCount: 123 });
    expect(zip).toHaveBeenCalledOnce();
    contextCounts.push(browser.contexts().length);
    expect(contextCounts).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(release).toHaveBeenCalledTimes(6);
    const failure = new Error("Fixture collection failure");
    const failing = Object.assign(expiresDuringZip(), { onPhaseStats: () => { throw failure; } });
    await expect(bestSeller.collect(category, date, failing)).rejects.toBe(failure);
    expect(browser.contexts()).toEqual([]);
    expect(release).toHaveBeenCalledTimes(7);
    expect(browser.isConnected()).toBe(true);
  } finally {
    await browser.close();
  }
}, 20_000);

it("cancels ZIP setup without closing another job's browser context", async () => {
  const browser = await chromium.launch({ headless: true });
  const release = vi.fn();
  vi.mocked(acquireAmazonBrowser).mockResolvedValue({ browser, release });
  const controller = new AbortController();
  vi.mocked(setDeliveryZipCode).mockImplementationOnce(async () => {
    controller.abort();
  });
  try {
    const otherContext = await browser.newContext();
    const otherPage = await otherContext.newPage();
    await expect(new PlaywrightAmazonSearchCollector().collect(keyword, date, {
      signal: controller.signal
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(browser.contexts()).toEqual([otherContext]);
    await expect(otherPage.evaluate(() => 42)).resolves.toBe(42);
    expect(release).toHaveBeenCalledOnce();
  } finally {
    await browser.close();
  }
}, 20_000);

it("cancels an in-flight review page without interrupting another browser context", async () => {
  const browser = await chromium.launch({ headless: true });
  const release = vi.fn();
  vi.mocked(acquireAmazonBrowser).mockResolvedValue({ browser, release });
  vi.stubEnv("AMAZON_COLLECT_BLOCK_RESOURCES", "false");
  vi.stubEnv("AMAZON_REVIEW_JITTER_MS", "0");
  vi.stubEnv("AMAZON_REVIEW_MIN_REQUEST_INTERVAL_MS", "0");
  resetSharedReviewRequestPacer();
  const zipSpy = vi.mocked(setDeliveryZipCode).mockClear();
  const controller = new AbortController();
  const requested = vi.fn();

  try {
    const otherContext = await browser.newContext();
    const otherPage = await otherContext.newPage();
    await otherPage.setContent("<h1>Other collection</h1>");
    const originalNewContext = browser.newContext.bind(browser);
    vi.spyOn(browser, "newContext").mockImplementationOnce(async (opts) => {
      const ctx = await originalNewContext(opts);
      await ctx.route("**/*", async (route) => {
        if (new URL(route.request().url()).pathname.startsWith("/product-reviews/")) {
          requested();
          controller.abort();
        }
        await route.abort().catch(() => undefined);
      });
      return ctx;
    });
    await expect(new PlaywrightAmazonReviewCollector().collect({ asin: "B0FIXTURE1", marketplace: "amazon.com" }, date, {
      signal: controller.signal
    })).rejects.toMatchObject({ name: "AbortError" });

    expect(zipSpy).not.toHaveBeenCalled();
    expect(requested).toHaveBeenCalledOnce();
    expect(browser.contexts()).toEqual([otherContext]);
    await expect(otherPage.locator("h1").innerText()).resolves.toBe("Other collection");
    expect(release).toHaveBeenCalledOnce();
  } finally {
    resetSharedReviewRequestPacer();
    await browser.close();
  }
}, 20_000);

it("waits for late review cards or a visible localized empty state", async () => {
  const browser = await chromium.launch({ headless: true });
  vi.mocked(acquireAmazonBrowser).mockResolvedValue({ browser, release: vi.fn() });
  vi.stubEnv("AMAZON_COLLECT_BLOCK_RESOURCES", "false");
  vi.stubEnv("AMAZON_REVIEW_JITTER_MS", "0");
  vi.stubEnv("AMAZON_REVIEW_MIN_REQUEST_INTERVAL_MS", "0");
  resetSharedReviewRequestPacer();
  const zipSpy = vi.mocked(setDeliveryZipCode).mockClear();
  const target = { marketplace: "amazon.com", maxPages: 1, criticalPass: false, topPass: false, topStarPass: false };
  const collector = new PlaywrightAmazonReviewCollector();
  const originalNewContext = browser.newContext.bind(browser);
  const newContextSpy = vi.spyOn(browser, "newContext");

  try {
    for (const content of [
      '<section id="R1" data-hook="review"><i class="a-icon-star"><span class="a-icon-alt">4.5 out of 5 stars</span></i><div data-hook="review-title">Late review</div><div data-hook="review-body">Works well.</div></section>',
      "<section>Keine Bewertungen</section>"
    ]) {
      const requested = vi.fn();
      const isEmpty = !content.includes('data-hook="review"');
      newContextSpy.mockImplementationOnce(async (opts) => {
        const ctx = await originalNewContext(opts);
        await ctx.route("**/*", async (route) => {
          requested();
          await route.fulfill({
            contentType: "text/html",
            body: `<div hidden>No reviews yet</div><main></main><script>
              setTimeout(() => document.querySelector('main').innerHTML = ${JSON.stringify(content)}, 200);
            </script>`
          });
        });
        return ctx;
      });
      const pages = await collector.collect({ ...target, asin: "B0FIXTURE1" }, date);
      expect(zipSpy).not.toHaveBeenCalled();
      expect(requested).toHaveBeenCalledOnce();
      expect(pages).toMatchObject([{
        zeroReviewPage: isEmpty,
        reviews: isEmpty ? [] : [{ externalReviewId: "R1", rating: 4.5, title: "Late review", body: "Works well." }]
      }]);
    }
  } finally {
    resetSharedReviewRequestPacer();
    await browser.close();
  }
}, 20_000);
