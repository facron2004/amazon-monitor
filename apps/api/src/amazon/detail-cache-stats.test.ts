import { afterEach, describe, expect, it } from "vitest";
import {
  detailCacheStats,
  recordDetailCacheHit,
  recordDetailCacheMiss,
  resetDetailCacheStats
} from "./detail-cache-stats.js";

afterEach(() => {
  resetDetailCacheStats();
});

describe("detail cache stats", () => {
  it("counts hits and misses separately", () => {
    recordDetailCacheHit();
    recordDetailCacheHit();
    recordDetailCacheMiss();
    expect(detailCacheStats()).toMatchObject({ hits: 2, misses: 1 });
  });

  it("returns a snapshot, not the live object", () => {
    const snapshot = detailCacheStats();
    recordDetailCacheHit();
    expect(snapshot.hits).toBe(0);
  });
});

describe("detail cache stats by source", () => {
  it("keeps keyword and category counters separate", () => {
    recordDetailCacheHit("keyword");
    recordDetailCacheMiss("category");
    recordDetailCacheHit("category");
    expect(detailCacheStats().bySource).toEqual({
      keyword: { hits: 1, misses: 0 },
      category: { hits: 1, misses: 1 }
    });
  });
});
