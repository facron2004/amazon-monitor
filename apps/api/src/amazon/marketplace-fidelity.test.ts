import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page } from "playwright";
import {
  MarketplaceRedirectError,
  assertMarketplaceFidelity,
  detectMarketplaceRedirect,
  marketplaceFidelityMode,
  resetMarketplaceFidelityWarnings,
  servedHostOf
} from "./marketplace-fidelity.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetMarketplaceFidelityWarnings();
});

function pageAt(url: string): Page {
  return { url: () => url } as unknown as Page;
}

describe("marketplace redirect detection", () => {
  it("treats www and non-www of the same site as the same market", () => {
    expect(detectMarketplaceRedirect("https://www.amazon.com/s?k=ice+maker", "amazon.com")).toBeNull();
    expect(detectMarketplaceRedirect("https://amazon.com/s?k=ice+maker", "www.amazon.com")).toBeNull();
    expect(detectMarketplaceRedirect("https://www.amazon.co.uk/dp/B0TEST", "UK")).toBeNull();
  });

  it("flags the geo redirect that silently mixes markets", () => {
    // The production failure: an amazon.com monitor served from a Singapore
    // egress lands on amazon.sg, whose prices are S$ and whose ranks describe a
    // different catalogue.
    const redirect = detectMarketplaceRedirect("https://www.amazon.sg/s?k=ice+maker&ref=mr_direct_us_sg_sg", "amazon.com");

    expect(redirect).toEqual({
      requestedHost: "www.amazon.com",
      servedHost: "www.amazon.sg",
      servedUrl: "https://www.amazon.sg/s?k=ice+maker&ref=mr_direct_us_sg_sg"
    });
  });

  it("distinguishes country sites that share a top-level domain", () => {
    expect(detectMarketplaceRedirect("https://www.amazon.co.jp/dp/B0", "amazon.co.uk")).toMatchObject({
      requestedHost: "www.amazon.co.uk",
      servedHost: "www.amazon.co.jp"
    });
  });

  it("keeps unparseable URLs and unknown marketplaces out of the guard", () => {
    expect(detectMarketplaceRedirect("about:blank", "amazon.com")).toBeNull();
    expect(detectMarketplaceRedirect("https://www.amazon.com/", "not-a-marketplace.example")).toBeNull();
    expect(servedHostOf("https://WWW.Amazon.COM/x")).toBe("amazon.com");
    expect(servedHostOf("nonsense")).toBeNull();
  });
});

describe("marketplace fidelity guard", () => {
  it("fails strict collection with an actionable message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const page = pageAt("https://www.amazon.sg/s?k=ice+maker");

    await expect(assertMarketplaceFidelity(page, "amazon.com", 'keyword "ice maker" page 1')).rejects.toThrow(
      MarketplaceRedirectError
    );
    await expect(assertMarketplaceFidelity(page, "amazon.com", "keyword \"ice maker\" page 1")).rejects.toThrow(
      /amazon\.com.*amazon\.sg[\s\S]*AMAZON_COLLECT_PROXIES/
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("defaults to strict so wrong-market data cannot be stored silently", () => {
    expect(marketplaceFidelityMode()).toBe("strict");
    vi.stubEnv("AMAZON_MARKETPLACE_FIDELITY", " WARN ");
    expect(marketplaceFidelityMode()).toBe("warn");
    vi.stubEnv("AMAZON_MARKETPLACE_FIDELITY", "off");
    expect(marketplaceFidelityMode()).toBe("off");
    vi.stubEnv("AMAZON_MARKETPLACE_FIDELITY", "nonsense");
    expect(marketplaceFidelityMode()).toBe("strict");
  });

  it("warns once per redirect pair when collection is allowed to continue", async () => {
    vi.stubEnv("AMAZON_MARKETPLACE_FIDELITY", "warn");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const page = pageAt("https://www.amazon.sg/s?k=ice+maker");

    await expect(assertMarketplaceFidelity(page, "amazon.com", "keyword 1")).resolves.toBeUndefined();
    await expect(assertMarketplaceFidelity(page, "amazon.com", "keyword 2")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/amazon\.com.*amazon\.sg/);
  });

  it("does nothing when the guard is off or the market matches", async () => {
    vi.stubEnv("AMAZON_MARKETPLACE_FIDELITY", "off");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(assertMarketplaceFidelity(pageAt("https://www.amazon.sg/"), "amazon.com", "keyword 1")).resolves.toBeUndefined();
    await expect(assertMarketplaceFidelity(pageAt("https://www.amazon.com/"), "amazon.com", "keyword 2")).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});
