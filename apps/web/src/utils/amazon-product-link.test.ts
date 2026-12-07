import { describe, expect, it } from "vitest";
import { amazonProductUrl } from "./amazon-product-link";

describe("Amazon product links", () => {
  it("uses the actual marketplace and normalizes market codes", () => {
    expect(amazonProductUrl({ asin: "b0abc12345", marketplace: "DE" })).toBe("https://www.amazon.de/dp/B0ABC12345");
    expect(amazonProductUrl({ asin: "B0ABC12345", marketplace: "amazon.co.jp" })).toBe("https://www.amazon.co.jp/dp/B0ABC12345");
  });

  it("prefers a valid snapshot product URL", () => {
    expect(amazonProductUrl({ asin: "B0ABC12345", marketplace: "US", productUrl: "https://www.amazon.co.uk/dp/B0ABC12345" })).toBe("https://www.amazon.co.uk/dp/B0ABC12345");
  });

  it("rejects malformed ASINs and foreign URLs instead of opening them", () => {
    expect(amazonProductUrl({ asin: "bad", marketplace: "US" })).toBeNull();
    expect(amazonProductUrl({ asin: "B0ABC12345", marketplace: "US", productUrl: "https://example.com/dp/B0ABC12345" })).toBeNull();
    expect(amazonProductUrl({ asin: "B0ABC12345", marketplace: "US", productUrl: "http://www.amazon.com/dp/B0ABC12345" })).toBeNull();
  });
});
