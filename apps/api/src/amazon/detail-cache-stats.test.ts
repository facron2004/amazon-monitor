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
    expect(detailCacheStats()).toEqual({ hits: 2, misses: 1 });
  });

  it("returns a snapshot, not the live object", () => {
    const snapshot = detailCacheStats();
    recordDetailCacheHit();
    expect(snapshot.hits).toBe(0);
  });
});
