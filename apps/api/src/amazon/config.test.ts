import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adsPressureThresholdPoints,
  brandConcentrationThresholdPoints,
  defaultZipCode,
  detailCacheMaxItems,
  detailConcurrency,
  expectedDeliveryLocation,
  pageDelayMs,
  reviewSyncTtlHours,
  searchRetryCount,
  timeoutMs
} from "./config.js";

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
