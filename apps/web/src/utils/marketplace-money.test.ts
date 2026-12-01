import { describe, expect, it } from "vitest";
import {
  formatMarketplaceMoney,
  formatMoneyForMarketplace,
  formatSignedMoneyForMarketplace,
  normalizeMarketplaceCode
} from "./marketplace-money";

describe("marketplace money formatting", () => {
  it.each([
    ["US", "US"],
    ["www.amazon.co.uk", "UK"],
    ["amazon.de", "DE"],
    ["JP", "JP"]
  ] as const)("normalizes %s", (marketplace, expected) => {
    expect(normalizeMarketplaceCode(marketplace)).toBe(expected);
  });

  it("keeps currencies separate and leaves missing values explicit", () => {
    expect(formatMarketplaceMoney(1234.5, "US")).toContain("$1,234.50");
    expect(formatMarketplaceMoney(1234.5, "DE")).toContain("1.234,50");
    expect(formatMarketplaceMoney(1234.5, "JP")).toContain("1,235");
    expect(formatMarketplaceMoney(null, "US")).toBe("--");
  });

  it("knows every supported marketplace", () => {
    expect(normalizeMarketplaceCode("amazon.ca")).toBe("CA");
    expect(normalizeMarketplaceCode("www.amazon.com.au")).toBe("AU");
    expect(normalizeMarketplaceCode("amazon.fr")).toBe("FR");
    expect(normalizeMarketplaceCode("amazon.it")).toBe("IT");
    expect(normalizeMarketplaceCode("ES")).toBe("ES");
    // amazon.com.au must win over the amazon.com prefix.
    expect(normalizeMarketplaceCode("https://www.amazon.com.au/bestsellers")).toBe("AU");
  });

  it("formats by marketplace and falls back to US for unknown rows", () => {
    expect(formatMoneyForMarketplace(1234.5, "amazon.ca")).toContain("CA$1,234.50");
    expect(formatMoneyForMarketplace(1234.5, "amazon.fr")).toContain("€");
    expect(formatMoneyForMarketplace(1234.5, "amazon.com.au")).toContain("A$1,234.50");
    expect(formatMoneyForMarketplace(99, null)).toBe("$99.00");
    expect(formatMoneyForMarketplace(null, "amazon.de")).toBe("-");
  });
});

describe("signed marketplace money", () => {
  it("keeps the sign outside the localized amount", () => {
    expect(formatSignedMoneyForMarketplace(12.5, "amazon.ca")).toBe("+CA$12.50");
    expect(formatSignedMoneyForMarketplace(-12.5, "amazon.de")).toContain("-");
    expect(formatSignedMoneyForMarketplace(-12.5, "amazon.de")).toContain("€");
    expect(formatSignedMoneyForMarketplace(0, "US")).toBe("$0.00");
    expect(formatSignedMoneyForMarketplace(null, "US")).toBe("-");
  });
});
