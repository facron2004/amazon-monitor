import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceptLanguage,
  adsPressureThresholdPoints,
  brandConcentrationThresholdPoints,
  browserMaxAgeMs,
  browserMaxUses,
  categoryBlockPenaltyMs,
  categoryJitterMs,
  categoryMinRequestIntervalMs,
  collectBlockCooldownMs,
  collectBreakerPauseMs,
  collectBreakerThreshold,
  defaultZipCode,
  detailBlockPenaltyMs,
  detailCacheMaxItems,
  detailConcurrency,
  detailJitterMs,
  detailMinRequestIntervalMs,
  expectedDeliveryLocation,
  marketplaceLocale,
  opportunityMinProducts,
  opportunityRatingFloor,
  pageDelayMs,
  proxyCooldownMs,
  proxyDynamicTtlMs,
  proxyFailClosed,
  queueStuckMinutes,
  retentionIntervalHours,
  retentionLogDays,
  retentionScreenshotDays,
  retryJitterRatio,
  reviewCriticalPages,
  reviewTopStarPages,
  reviewTopStarPositiveShareThreshold,
  reviewMaxPages,
  reviewSyncTtlHours,
  searchBlockPenaltyMs,
  searchJitterMs,
  searchMinRequestIntervalMs,
  searchRetryCount,
  timeoutMs
} from "./config.js";
import { workerSettings } from "../worker-settings.js";

const envExamplePath = fileURLToPath(new URL("../../../../.env.example", import.meta.url));

/** Reads the value `.env.example` documents for a key (commented or active). */
function templateDefault(key: string): number {
  for (const line of readFileSync(envExamplePath, "utf-8").split(/\r?\n/)) {
    const match = /^#?\s*([A-Z][A-Z0-9_]{2,})\s*=\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (match && match[1] === key) return Number(match[2]);
  }
  throw new Error(`${key} is not documented in .env.example`);
}

describe("amazon config env parsing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("falls back when integer env values are blank or invalid", () => {
    vi.stubEnv("AMAZON_COLLECT_TIMEOUT_MS", "");
    expect(timeoutMs()).toBe(30000);

    vi.stubEnv("AMAZON_COLLECT_TIMEOUT_MS", "abc");
    expect(timeoutMs()).toBe(30000);
  });

  it("clamps numeric env values to safe integer bounds", () => {
    vi.stubEnv("AMAZON_COLLECT_DETAIL_CONCURRENCY", "999999");
    expect(detailConcurrency()).toBe(10);

    vi.stubEnv("AMAZON_COLLECT_PAGE_DELAY_MS", "-20");
    expect(pageDelayMs()).toBe(0);

    vi.stubEnv("AMAZON_COLLECT_SEARCH_RETRIES", "3.9");
    expect(searchRetryCount()).toBe(3);
  });
});

describe("amazon postal code defaults", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses a site-appropriate postal code and city per marketplace", () => {
    expect(defaultZipCode(null, "amazon.com")).toBe("97201");
    expect(defaultZipCode(null, "amazon.ca")).toBe("M5V 2T6");
    expect(defaultZipCode(null, "amazon.co.uk")).toBe("SW1A 1AA");
    expect(defaultZipCode(null, "amazon.de")).toBe("10115");
    expect(defaultZipCode(null, "amazon.fr")).toBe("75001");
    expect(defaultZipCode(null, "amazon.it")).toBe("00144");
    expect(defaultZipCode(null, "amazon.es")).toBe("28001");
    expect(defaultZipCode(null, "amazon.co.jp")).toBe("100-0001");
    expect(defaultZipCode(null, "amazon.com.au")).toBe("2000");
    expect(expectedDeliveryLocation("M5V 2T6", "amazon.ca").test("Delivering to Toronto M5V 2T6")).toBe(true);
    expect(expectedDeliveryLocation("SW1A 1AA", "amazon.co.uk").test("Deliver to London")).toBe(true);
  });

  it("prefers the monitor postal code, then the site env override", () => {
    vi.stubEnv("AMAZON_ZIP_CODE_CA", "H2Y 1C6");
    expect(defaultZipCode(null, "amazon.ca")).toBe("H2Y 1C6");
    expect(defaultZipCode("K1A 0B1", "amazon.ca")).toBe("K1A 0B1");
    // The US slot keeps respecting AMAZON_ZIP_CODE only.
    vi.stubEnv("AMAZON_ZIP_CODE", "10001");
    expect(defaultZipCode(null, "amazon.com")).toBe("10001");
    expect(defaultZipCode(null, "amazon.de")).toBe("10115");
  });

  it("matches postal codes regardless of the spacing Amazon prints", () => {
    const pattern = expectedDeliveryLocation("M5V2T6", "amazon.ca");
    expect(pattern.test("Toronto M5V 2T6")).toBe(true);
    expect(pattern.test("Toronto M5V2T6")).toBe(true);
    expect(pattern.test("Deliver to Ottawa")).toBe(false);
  });

  it("does not allow custom user ZIP codes to match the fallback default city", () => {
    const customUs = expectedDeliveryLocation("10001", "amazon.com");
    expect(customUs.test("Deliver to Portland 97201")).toBe(false);
    expect(customUs.test("Deliver to New York 10001")).toBe(true);
    expect(expectedDeliveryLocation("97201", "amazon.com").test("Deliver to Portland")).toBe(true);
    expect(expectedDeliveryLocation("2000", "amazon.com.au").test("2000W appliance")).toBe(false);
    expect(expectedDeliveryLocation("2000", "amazon.com.au").test("Sydney 2000")).toBe(true);
  });
});

describe("locale, pacing, proxy, and breaker config helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("formats acceptLanguage cleanly with base tag and no duplicate en,en", () => {
    expect(acceptLanguage("de_DE")).toBe("de-DE,de;q=0.9,en;q=0.8");
    expect(acceptLanguage("ja_JP")).toBe("ja-JP,ja;q=0.9,en;q=0.8");
    expect(acceptLanguage("en_US")).toBe("en-US,en;q=0.9");
    expect(acceptLanguage("en_GB")).toBe("en-GB,en;q=0.9");
    expect(acceptLanguage("en")).toBe("en");
    expect(acceptLanguage("de")).toBe("de,en;q=0.9");
  });

  it("maps marketplaces to BCP-47 locales", () => {
    expect(marketplaceLocale("amazon.com")).toBe("en-US");
    expect(marketplaceLocale("DE")).toBe("de-DE");
    expect(marketplaceLocale("www.amazon.co.jp")).toBe("ja-JP");
    expect(marketplaceLocale("www.amazon.com.au")).toBe("en-AU");
    expect(marketplaceLocale("www.amazon.com.mx")).toBe("es-MX");
    expect(marketplaceLocale("UK")).toBe("en-GB");
  });

  it("syncs pacing, breaker, proxy, and browser rotation defaults with .env.example", () => {
    expect(retryJitterRatio()).toBe(templateDefault("AMAZON_COLLECT_RETRY_JITTER_RATIO"));
    expect(searchMinRequestIntervalMs()).toBe(templateDefault("AMAZON_SEARCH_MIN_REQUEST_INTERVAL_MS"));
    expect(searchJitterMs()).toBe(templateDefault("AMAZON_SEARCH_JITTER_MS"));
    expect(searchBlockPenaltyMs()).toBe(templateDefault("AMAZON_SEARCH_BLOCK_PENALTY_MS"));
    expect(categoryMinRequestIntervalMs()).toBe(templateDefault("AMAZON_CATEGORY_MIN_REQUEST_INTERVAL_MS"));
    expect(categoryJitterMs()).toBe(templateDefault("AMAZON_CATEGORY_JITTER_MS"));
    expect(categoryBlockPenaltyMs()).toBe(templateDefault("AMAZON_CATEGORY_BLOCK_PENALTY_MS"));
    expect(detailMinRequestIntervalMs()).toBe(templateDefault("AMAZON_DETAIL_MIN_REQUEST_INTERVAL_MS"));
    expect(detailJitterMs()).toBe(templateDefault("AMAZON_DETAIL_JITTER_MS"));
    expect(detailBlockPenaltyMs()).toBe(templateDefault("AMAZON_DETAIL_BLOCK_PENALTY_MS"));
    expect(collectBlockCooldownMs()).toBe(templateDefault("AMAZON_COLLECT_BLOCKED_COOLDOWN_MS"));
    expect(collectBreakerThreshold()).toBe(templateDefault("AMAZON_COLLECT_BREAKER_THRESHOLD"));
    expect(collectBreakerPauseMs()).toBe(templateDefault("AMAZON_COLLECT_BREAKER_PAUSE_MS"));
    expect(proxyCooldownMs()).toBe(templateDefault("AMAZON_COLLECT_PROXY_COOLDOWN_MS"));
    expect(proxyDynamicTtlMs()).toBe(templateDefault("AMAZON_COLLECT_PROXY_TTL_MS"));
    expect(proxyFailClosed()).toBe(false);
    expect(browserMaxUses()).toBe(templateDefault("AMAZON_BROWSER_MAX_USES"));
    expect(browserMaxAgeMs()).toBe(templateDefault("AMAZON_BROWSER_MAX_AGE_MS"));

    vi.stubEnv("AMAZON_COLLECT_PROXY_FAIL_CLOSED", "true");
    expect(proxyFailClosed()).toBe(true);
  });
});

describe("adsPressureThresholdPoints", () => {
  it("defaults to 15 and honours the environment override", () => {
    expect(adsPressureThresholdPoints()).toBe(15);
    vi.stubEnv("AMAZON_ADS_PRESSURE_THRESHOLD_POINTS", "25");
    expect(adsPressureThresholdPoints()).toBe(25);
    vi.unstubAllEnvs();
  });
});

describe("brandConcentrationThresholdPoints", () => {
  it("defaults to 10 and honours the environment override", () => {
    expect(brandConcentrationThresholdPoints()).toBe(10);
    vi.stubEnv("AMAZON_BRAND_CONCENTRATION_THRESHOLD_POINTS", "20");
    expect(brandConcentrationThresholdPoints()).toBe(20);
    vi.unstubAllEnvs();
  });
});

describe("documented defaults", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps the detail cache size in sync with .env.example", () => {
    expect(detailCacheMaxItems()).toBe(templateDefault("AMAZON_COLLECT_DETAIL_CACHE_ITEMS"));
  });

  it("keeps the review sync TTL in sync with .env.example", () => {
    expect(reviewSyncTtlHours()).toBe(templateDefault("AMAZON_REVIEW_SYNC_TTL_HOURS"));
  });
});

describe("price/quality opportunity thresholds", () => {
  afterEach(() => {
    delete process.env.AMAZON_OPPORTUNITY_RATING_FLOOR;
    delete process.env.AMAZON_OPPORTUNITY_MIN_PRODUCTS;
  });

  it("defaults to a 4.4 rating floor and three listings", () => {
    expect(opportunityRatingFloor()).toBe(4.4);
    expect(opportunityMinProducts()).toBe(3);
  });

  it("accepts a valid rating floor and falls back for malformed values", () => {
    process.env.AMAZON_OPPORTUNITY_RATING_FLOOR = "4.2";
    expect(opportunityRatingFloor()).toBe(4.2);
    process.env.AMAZON_OPPORTUNITY_RATING_FLOOR = "9";
    expect(opportunityRatingFloor()).toBe(4.4);
    process.env.AMAZON_OPPORTUNITY_RATING_FLOOR = "not-a-number";
    expect(opportunityRatingFloor()).toBe(4.4);
  });

  it("clamps the listing minimum into the supported range", () => {
    process.env.AMAZON_OPPORTUNITY_MIN_PRODUCTS = "0";
    expect(opportunityMinProducts()).toBe(1);
    process.env.AMAZON_OPPORTUNITY_MIN_PRODUCTS = "500";
    expect(opportunityMinProducts()).toBe(100);
  });
});

describe("collection knobs match the documented template defaults", () => {
  it("keeps thresholds, retention windows and review pages in sync", () => {
    vi.unstubAllEnvs();
    expect(opportunityRatingFloor()).toBe(templateDefault("AMAZON_OPPORTUNITY_RATING_FLOOR"));
    expect(opportunityMinProducts()).toBe(templateDefault("AMAZON_OPPORTUNITY_MIN_PRODUCTS"));
    expect(retentionLogDays()).toBe(templateDefault("AMAZON_RETENTION_LOG_DAYS"));
    expect(retentionScreenshotDays()).toBe(templateDefault("AMAZON_RETENTION_SCREENSHOT_DAYS"));
    expect(retentionIntervalHours()).toBe(templateDefault("AMAZON_RETENTION_INTERVAL_HOURS"));
    expect(adsPressureThresholdPoints()).toBe(templateDefault("AMAZON_ADS_PRESSURE_THRESHOLD_POINTS"));
    expect(brandConcentrationThresholdPoints()).toBe(
      templateDefault("AMAZON_BRAND_CONCENTRATION_THRESHOLD_POINTS")
    );
    expect(reviewMaxPages()).toBe(templateDefault("AMAZON_REVIEW_MAX_PAGES"));
    expect(reviewCriticalPages()).toBe(templateDefault("AMAZON_REVIEW_CRITICAL_PAGES"));
  });
});

describe("worker settings match the documented template defaults", () => {
  it("keeps queue tunables in sync with .env.example", () => {
    vi.unstubAllEnvs();
    const settings = workerSettings();
    expect(settings.pollIntervalMs).toBe(templateDefault("AMAZON_COLLECT_POLL_INTERVAL_MS"));
    expect(settings.concurrency).toBe(templateDefault("AMAZON_WORKER_CONCURRENCY"));
    expect(settings.jobTimeoutMs).toBe(templateDefault("AMAZON_WORKER_JOB_TIMEOUT_MS"));
    expect(settings.heartbeatIntervalMs).toBe(templateDefault("AMAZON_WORKER_HEARTBEAT_MS"));
    expect(settings.reaperIntervalMs).toBe(templateDefault("AMAZON_WORKER_REAPER_INTERVAL_MS"));
    expect(settings.leaseDurationMs).toBe(templateDefault("AMAZON_WORKER_LEASE_MS"));
    expect(settings.drainTimeoutMs).toBe(templateDefault("AMAZON_WORKER_DRAIN_TIMEOUT_MS"));
    expect(settings.maxRetries).toBe(templateDefault("AMAZON_COLLECT_MAX_RETRIES"));
  });
});

describe("queue stuck threshold", () => {
  it("defaults to 60 minutes and tracks the template", () => {
    vi.unstubAllEnvs();
    expect(queueStuckMinutes()).toBe(60);
    expect(queueStuckMinutes()).toBe(templateDefault("AMAZON_QUEUE_STUCK_MINUTES"));
  });
});

describe("five-star review supplement knobs", () => {
  it("default to disabled pages and a 60% positive share, matching the template", () => {
    vi.unstubAllEnvs();
    expect(reviewTopStarPages()).toBe(0);
    expect(reviewTopStarPositiveShareThreshold()).toBe(60);
    expect(reviewTopStarPages()).toBe(templateDefault("AMAZON_REVIEW_TOP_STAR_PAGES"));
    expect(reviewTopStarPositiveShareThreshold()).toBe(
      templateDefault("AMAZON_REVIEW_TOP_STAR_POSITIVE_SHARE")
    );
  });
});
