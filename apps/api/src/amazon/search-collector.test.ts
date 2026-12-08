import type { KeywordMonitor, SerpProductInput } from "@amazon-monitor/shared";
import type { Browser, BrowserContext, Page } from "playwright";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./browser.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./browser.js")>(),
  acquireAmazonBrowser: vi.fn(),
  installResourceBlocker: vi.fn(async () => undefined),
  waitForNetworkIdleIfEnabled: vi.fn(async () => undefined),
  reportBrowserProxyFailure: vi.fn(),
  reportBrowserProxySuccess: vi.fn(),
  getBrowserProxyUrl: vi.fn(() => "http://proxy.local:8080")
}));

vi.mock("./context.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./context.js")>(),
  createAmazonContext: vi.fn(),
  closeAmazonContext: vi.fn(async () => undefined),
  hasVerifiedDeliveryZip: vi.fn(() => true)
}));

vi.mock("./detail-collector.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./detail-collector.js")>(),
  collectPageProductDetailRanks: vi.fn(async (_ctx, _kw, products: SerpProductInput[]) => ({
    products,
    collectedCount: products.length
  }))
}));

import { acquireAmazonBrowser, reportBrowserProxyFailure, reportBrowserProxySuccess } from "./browser.js";
import { createAmazonContext } from "./context.js";
import { resetSharedSearchRequestPacer } from "./request-pacer.js";
import { PlaywrightAmazonSearchCollector, extractSearchCardsWithScroll } from "./search-collector.js";

beforeEach(() => {
  vi.stubEnv("AMAZON_SEARCH_MIN_REQUEST_INTERVAL_MS", "0");
  vi.stubEnv("AMAZON_SEARCH_JITTER_MS", "0");
  vi.stubEnv("AMAZON_SEARCH_BLOCK_PENALTY_MS", "0");
  vi.stubEnv("AMAZON_COLLECT_SEARCH_RETRY_DELAY_MS", "0");
  vi.stubEnv("AMAZON_COLLECT_RETRY_JITTER_RATIO", "0");
  vi.stubEnv("AMAZON_SEARCH_SCROLL_PASSES", "0");
  resetSharedSearchRequestPacer();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  resetSharedSearchRequestPacer();
});

function makeProduct(index: number, isSponsored = false): SerpProductInput {
  return {
    asin: `B0CARD${String(index).padStart(4, "0")}`,
    title: `Product ${index}`,
    brand: "Acme",
    imageUrl: "",
    productUrl: `https://www.amazon.com/dp/B0CARD${String(index).padStart(4, "0")}`,
    currentPrice: 49.99,
    originalPrice: null,
    couponText: null,
    currency: "$",
    rating: 4.5,
    reviewCount: 100,
    isSponsored,
    isPrime: true,
    dealBadge: null,
    deliveryText: null
  };
}

describe("extractSearchCardsWithScroll safeguards", () => {
  it("does not skip scrolling when meta.perPage is noisy (<10) or filled mostly by sponsored cards", async () => {
    vi.stubEnv("AMAZON_SEARCH_SCROLL_DELAY_MS", "0");
    vi.stubEnv("AMAZON_SEARCH_SCROLL_PASSES", "1");
    vi.stubEnv("AMAZON_SEARCH_EXPECTED_CARDS", "48");

    const initial = [
      ...Array.from({ length: 12 }, (_, i) => makeProduct(i, false)),
      ...Array.from({ length: 4 }, (_, i) => makeProduct(100 + i, true))
    ];
    const scrolled = [
      ...initial,
      ...Array.from({ length: 8 }, (_, i) => makeProduct(20 + i, false))
    ];

    let evaluateStep = 0;
    const page = {
      evaluate: vi.fn(async (fnOrScript: unknown) => {
        if (typeof fnOrScript === "string") {
          return undefined;
        }
        const fnName = (fnOrScript as { name?: string })?.name;
        if (fnName === "extractSearchResultMeta") {
          return { start: 1, end: 16, total: 500, perPage: 16, text: "1-16 of 500 results" };
        }
        evaluateStep += 1;
        return evaluateStep === 1 ? initial : scrolled;
      }),
      waitForSelector: vi.fn(async () => undefined),
      fill: vi.fn(async () => undefined),
      click: vi.fn(async () => undefined),
      waitForNavigation: vi.fn(async () => ({ status: () => options.status ?? 200, headers: () => ({}) })),
      waitForTimeout: vi.fn(async () => undefined),
      mouse: { wheel: vi.fn(async () => undefined) }
    } as unknown as Page;

    const result = await extractSearchCardsWithScroll(page);
    expect(result.products).toHaveLength(24);
    expect(page.mouse.wheel).toHaveBeenCalledOnce();
  });

  it("ignores bogus small perPage metadata (<10) such as '1-2 day'", async () => {
    vi.stubEnv("AMAZON_SEARCH_SCROLL_DELAY_MS", "0");
    vi.stubEnv("AMAZON_SEARCH_SCROLL_PASSES", "1");
    vi.stubEnv("AMAZON_SEARCH_EXPECTED_CARDS", "48");

    const initial = Array.from({ length: 6 }, (_, i) => makeProduct(i, false));
    const scrolled = Array.from({ length: 12 }, (_, i) => makeProduct(i, false));

    let evaluateStep = 0;
    const page = {
      evaluate: vi.fn(async (fnOrScript: unknown) => {
        if (typeof fnOrScript === "string") return undefined;
        const fnName = (fnOrScript as { name?: string })?.name;
        if (fnName === "extractSearchResultMeta") {
          return { start: 1, end: 2, total: null, perPage: 2, text: "1-2 day shipping" };
        }
        evaluateStep += 1;
        return evaluateStep === 1 ? initial : scrolled;
      }),
      waitForSelector: vi.fn(async () => undefined),
      fill: vi.fn(async () => undefined),
      click: vi.fn(async () => undefined),
      waitForNavigation: vi.fn(async () => ({ status: () => options.status ?? 200, headers: () => ({}) })),
      waitForTimeout: vi.fn(async () => undefined),
      mouse: { wheel: vi.fn(async () => undefined) }
    } as unknown as Page;

    const result = await extractSearchCardsWithScroll(page);
    expect(result.products).toHaveLength(12);
    expect(page.mouse.wheel).toHaveBeenCalledOnce();
  });
});

describe("PlaywrightAmazonSearchCollector resilience", () => {
  const keyword: KeywordMonitor = {
    id: 1,
    orgId: 1,
    keyword: "ice maker",
    marketplace: "amazon.com",
    priority: "normal",
    language: "en_US",
    categoryTag: null,
    zipCode: "97201",
    crawlPages: 1,
    status: "enabled",
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    lastCollectedAt: null,
    todayStatus: "pending"
  };

  function makeSerpPage(options: {
    status?: number;
    robotGateOnFirstCheck?: boolean;
    cards?: SerpProductInput[];
  }) {
    const visited: string[] = [];
    let checked = false;
    const page = {
      goto: vi.fn(async (url: string) => {
        visited.push(url);
        return { status: () => options.status ?? 200, headers: () => ({}) };
      }),
      url: vi.fn(() => visited[visited.length - 1] ?? "https://www.amazon.com/s?k=ice+maker&page=1"),
      title: vi.fn(async () => "Amazon.com : ice maker"),
      locator: vi.fn((selector: string) => ({
        count: vi.fn(async () => {
          if (selector === "#continueCheck") {
            if (options.robotGateOnFirstCheck && !checked) {
              return 1;
            }
            return 0;
          }
          if (selector.includes("s-search-result")) return 1;
          return 0;
        }),
        check: vi.fn(async () => undefined),
        click: vi.fn(async () => {
          checked = true;
        }),
        innerText: vi.fn(async () => {
          if (options.robotGateOnFirstCheck && !checked) {
            return "Check the box to continue.";
          }
          return "Amazon search results";
        })
      })),
      evaluate: vi.fn(async (fn: { name?: string }) => {
        if (fn?.name === "extractSearchResultMeta") return null;
        return options.cards ?? [makeProduct(1)];
      }),
      waitForSelector: vi.fn(async () => undefined),
      fill: vi.fn(async () => undefined),
      click: vi.fn(async () => undefined),
      waitForNavigation: vi.fn(async () => ({ status: () => options.status ?? 200, headers: () => ({}) })),
      waitForTimeout: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      screenshot: vi.fn(async () => undefined)
    } as unknown as Page;
    return { page, visited };
  }

  it("re-opens the search URL directly after robot-check gate passes without rotating context", async () => {
    const first = makeSerpPage({ robotGateOnFirstCheck: true });
    const second = makeSerpPage({ robotGateOnFirstCheck: false });
    let pageIdx = 0;
    const context = {
      newPage: vi.fn(async () => (pageIdx++ === 0 ? first.page : second.page))
    } as unknown as BrowserContext;
    const browser = { isConnected: () => true } as unknown as Browser;
    const release = vi.fn();
    vi.mocked(acquireAmazonBrowser).mockResolvedValue({ browser, release });
    vi.mocked(createAmazonContext).mockResolvedValue(context);

    const collector = new PlaywrightAmazonSearchCollector();
    const pages = await collector.collect(keyword, "2026-12-07");

    expect(pages).toHaveLength(1);
    expect(acquireAmazonBrowser).toHaveBeenCalledTimes(1);
    expect(createAmazonContext).toHaveBeenCalledTimes(1);
    expect(second.visited[0]).toBe("https://www.amazon.com/s?k=ice+maker&page=1");
  });

  it("rotates proxy/context on HTTP 429 throttle and reports phase telemetry", async () => {
    const throttled = makeSerpPage({ status: 429 });
    const healthy = makeSerpPage({ status: 200 });
    const firstBrowser = { id: "b1", isConnected: () => true } as unknown as Browser;
    const secondBrowser = { id: "b2", isConnected: () => true } as unknown as Browser;
    const firstRelease = vi.fn();
    const secondRelease = vi.fn();
    const firstContext = { newPage: vi.fn(async () => throttled.page) } as unknown as BrowserContext;
    const secondContext = { newPage: vi.fn(async () => healthy.page) } as unknown as BrowserContext;

    vi.mocked(acquireAmazonBrowser)
      .mockResolvedValueOnce({ browser: firstBrowser, release: firstRelease })
      .mockResolvedValueOnce({ browser: secondBrowser, release: secondRelease });
    vi.mocked(createAmazonContext)
      .mockResolvedValueOnce(firstContext)
      .mockResolvedValueOnce(secondContext);

    const onPhaseStats = vi.fn();
    const collector = new PlaywrightAmazonSearchCollector();
    const pages = await collector.collect(keyword, "2026-12-07", { onPhaseStats });

    expect(pages).toHaveLength(1);
    expect(reportBrowserProxyFailure).toHaveBeenCalledWith(firstBrowser);
    expect(reportBrowserProxySuccess).toHaveBeenCalledWith(secondBrowser);
    expect(firstRelease).toHaveBeenCalledOnce();
    expect(secondRelease).toHaveBeenCalledOnce();
    expect(healthy.visited[0]).toBe("https://www.amazon.com/");
    expect(onPhaseStats).toHaveBeenCalledWith(
      expect.objectContaining({
        pageCount: 1,
        cardCount: 1,
        detailCount: 1,
        detailBreakerTripped: false,
        zipVerified: true,
        proxyUsed: "http://proxy.local:8080"
      })
    );
  });
});
