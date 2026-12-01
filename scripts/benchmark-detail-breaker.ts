/**
 * Measure what the detail-page failure breaker saves when Amazon starts
 * throttling: the collector opens product pages until they stop answering, and
 * without the breaker every remaining product still waits out its own
 * navigation timeout.
 *
 * Everything runs against a local fixture server, so the benchmark never touches
 * Amazon. Run with:
 *
 *   npm run benchmark:detail-breaker
 *
 * Optional flags: --products <n> (default 48), --concurrency <n> (default 5),
 * --timeout-ms <n> (default 800), --throttle-after <n> (default 5).
 */
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { chromium, type BrowserContext } from "playwright";
import type { KeywordMonitor, SerpProductInput } from "@amazon-monitor/shared";
import { collectPageProductDetailRanks } from "../apps/api/src/amazon/detail-collector.js";
import { DetailFailureBreaker } from "../apps/api/src/amazon/detail-failure-breaker.js";

interface Options {
  products: number;
  concurrency: number;
  timeoutMs: number;
  throttleAfter: number;
}

interface ScenarioResult {
  scenario: "breaker-off" | "breaker-on";
  elapsedMs: number;
  requests: number;
  enrichedCount: number;
}

const options = parseOptions(process.argv.slice(2));

let hits = 0;
const server = createServer((request, response) => {
  hits += 1;
  if (hits > options.throttleAfter) {
    // Throttled: never answer. The collector's navigation timeout is the only
    // thing that ends this request, which is exactly the production symptom.
    return;
  }
  const asin = /\/(?:dp|product-reviews)\/([A-Z0-9]{10})/.exec(request.url ?? "")?.[1] ?? "B0FIXTURE1";
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(detailPageHtml(asin));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const address = server.address();
const port = typeof address === "object" && address ? address.port : 0;
const origin = `http://127.0.0.1:${port}`;

process.env.AMAZON_COLLECT_DETAIL_CONCURRENCY = String(options.concurrency);
process.env.AMAZON_COLLECT_DETAIL_TIMEOUT_MS = String(options.timeoutMs);
process.env.AMAZON_COLLECT_WAIT_NETWORK_IDLE = "false";

const browser = await chromium.launch({ headless: true });
const originalWarn = console.warn;
console.warn = () => undefined;
try {
  const off = await runScenario("breaker-off", browser, 0);
  hits = 0;
  const on = await runScenario("breaker-on", browser, 5);
  console.warn = originalWarn;
  console.log(JSON.stringify({ options, results: [off, on] }, null, 2));
} finally {
  console.warn = originalWarn;
  await browser.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  // Hung fixture responses keep their sockets open.
  server.closeAllConnections?.();
}

function parseOptions(args: string[]): Options {
  const read = (flag: string, fallback: number): number => {
    const index = args.indexOf(flag);
    if (index === -1 || !args[index + 1]) return fallback;
    const value = Number(args[index + 1]);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  };
  return {
    products: read("--products", 48),
    concurrency: read("--concurrency", 5),
    timeoutMs: read("--timeout-ms", 800),
    throttleAfter: read("--throttle-after", 5)
  };
}

async function runScenario(
  scenario: ScenarioResult["scenario"],
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  failureLimit: number
): Promise<ScenarioResult> {
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const hitsBefore = hits;
  const products = buildProducts(options.products);
  const breaker = new DetailFailureBreaker(failureLimit);
  const startedAt = performance.now();
  try {
    const result = await collectPageProductDetailRanks(
      context,
      buildKeywordMonitor(),
      products,
      1,
      "2026-12-03",
      products.length,
      new Map(),
      { detailBreaker: breaker }
    );
    return {
      scenario,
      elapsedMs: Math.round(performance.now() - startedAt),
      requests: hits - hitsBefore,
      enrichedCount: result.collectedCount
    };
  } finally {
    await context.close().catch(() => undefined);
  }
}

function buildProducts(count: number): SerpProductInput[] {
  return Array.from({ length: count }, (_, index) => {
    const asin = `B0FIX${String(index).padStart(5, "0")}`;
    return {
      asin,
      title: `Fixture Ice Maker ${index}`,
      brand: "FixtureBrand",
      imageUrl: "",
      productUrl: `${origin}/dp/${asin}`,
      currentPrice: 99.99,
      couponText: null,
      currency: "$",
      rating: null,
      reviewCount: null,
      isSponsored: false,
      isPrime: false,
      dealBadge: null,
      deliveryText: null
    };
  });
}

function buildKeywordMonitor(): KeywordMonitor {
  return {
    id: 1,
    orgId: 1,
    keyword: "fixture ice maker",
    marketplace: "amazon.com",
    zipCode: "97201",
    language: "en_US",
    categoryTag: null,
    crawlPages: 1,
    priority: "C",
    status: "enabled",
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
    lastCollectedAt: null,
    todayStatus: "pending"
  };
}

function detailPageHtml(asin: string): string {
  return `<!doctype html><html><head><title>Fixture product</title></head><body>
    <span id="productTitle">Fixture Ice Maker ${asin}</span>
    <div id="corePriceDisplay_desktop_feature_div"><span class="a-price"><span class="a-offscreen">$99.99</span></span></div>
    <div id="averageCustomerReviews">
      <span id="acrPopover" title="4.5 out of 5 stars"><span class="a-icon-alt">4.5 out of 5 stars</span></span>
      <span id="acrCustomerReviewText">1,200 ratings</span>
    </div>
    <ul><li id="SalesRank">Best Sellers Rank #12 in Ice Makers</li></ul>
  </body></html>`;
}
