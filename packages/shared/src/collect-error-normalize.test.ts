import { describe, expect, it } from "vitest";
import { normalizeCollectErrorForGrouping } from "./collect-error-normalize.js";

describe("normalizeCollectErrorForGrouping", () => {
  it("merges messages that only differ by ASIN or URL", () => {
    expect(normalizeCollectErrorForGrouping("Detail rank collection failed for ASIN B0ABC12345")).toBe(
      "Detail rank collection failed for ASIN <asin>"
    );
    expect(normalizeCollectErrorForGrouping("Failed to open https://www.amazon.com/dp/B0ABC12345?th=1")).toBe(
      "Failed to open <url>"
    );
  });

  it("replaces timestamps, dates and quoted values", () => {
    expect(
      normalizeCollectErrorForGrouping('Amazon blocked search collection at 2026-12-02T03:00:00.000Z (price "29.99")')
    ).toBe('Amazon blocked search collection at <timestamp> (price "<value>")');
    expect(normalizeCollectErrorForGrouping("Timeout after 15 秒 on 2026-12-01")).toBe(
      "Timeout after <n> 秒 on <date>"
    );
  });

  it("keeps the first line and trims long messages", () => {
    expect(normalizeCollectErrorForGrouping("First line\nsecond line")).toBe("First line");
    expect(normalizeCollectErrorForGrouping("x".repeat(400))).toHaveLength(300);
    expect(normalizeCollectErrorForGrouping("")).toBe("");
  });
});
