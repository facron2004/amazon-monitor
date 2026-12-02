import { describe, expect, it } from "vitest";
import { PlaywrightAmazonSearchCollector } from "./search-collector.js";

type WithCache = { detailRankCache: Map<string, unknown> };

describe("keyword detail cache", () => {
  it("shares the detail rank cache across collector instances", () => {
    const first = new PlaywrightAmazonSearchCollector();
    const second = new PlaywrightAmazonSearchCollector();

    expect((first as unknown as WithCache).detailRankCache).toBe(
      (second as unknown as WithCache).detailRankCache
    );
  });
});
