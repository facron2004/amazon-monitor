import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  collectionPausedForMs,
  getCollectionBreakerStates,
  recordCollectionBlocked,
  recordCollectionSucceeded,
  resetCollectionBreakers
} from "./collect-breaker.js";

describe("collect-breaker", () => {
  beforeEach(() => {
    resetCollectionBreakers();
    delete process.env.AMAZON_COLLECT_BREAKER_THRESHOLD;
    delete process.env.AMAZON_COLLECT_BREAKER_PAUSE_MS;
    delete process.env.AMAZON_COLLECT_BLOCKED_COOLDOWN_MS;
  });

  afterEach(() => {
    resetCollectionBreakers();
    vi.useRealTimers();
    delete process.env.AMAZON_COLLECT_BREAKER_THRESHOLD;
    delete process.env.AMAZON_COLLECT_BREAKER_PAUSE_MS;
    delete process.env.AMAZON_COLLECT_BLOCKED_COOLDOWN_MS;
  });

  it("isolates circuit breakers by (taskType, marketplace)", () => {
    process.env.AMAZON_COLLECT_BREAKER_THRESHOLD = "2";
    process.env.AMAZON_COLLECT_BREAKER_PAUSE_MS = "60000";
    process.env.AMAZON_COLLECT_BLOCKED_COOLDOWN_MS = "15000";

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T00:00:00.000Z"));

    const firstDelay = recordCollectionBlocked("keyword_collect", "www.amazon.com");
    expect(firstDelay).toBe(15_000);
    expect(collectionPausedForMs("keyword_collect", "amazon.com")).toBe(0);

    const tripDelay = recordCollectionBlocked("keyword_collect", "amazon.com");
    expect(tripDelay).toBe(60_000);
    expect(collectionPausedForMs("keyword_collect", "amazon.com")).toBe(60_000);
    // Other marketplaces and task types stay unaffected.
    expect(collectionPausedForMs("keyword_collect", "amazon.de")).toBe(0);
    expect(collectionPausedForMs("category_collect", "amazon.com")).toBe(0);

    const states = getCollectionBreakerStates();
    expect(states).toEqual([
      {
        taskType: "keyword_collect",
        marketplace: "amazon.com",
        consecutiveBlocks: 2,
        pausedUntil: "2026-12-07T00:01:00.000Z",
        pausedForMs: 60_000
      }
    ]);
  });

  it("resets on success and allows half-open recovery after pause expires", () => {
    process.env.AMAZON_COLLECT_BREAKER_THRESHOLD = "2";
    process.env.AMAZON_COLLECT_BREAKER_PAUSE_MS = "30000";
    process.env.AMAZON_COLLECT_BLOCKED_COOLDOWN_MS = "5000";

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T00:00:00.000Z"));

    recordCollectionBlocked("category_collect", "amazon.co.uk");
    recordCollectionBlocked("category_collect", "amazon.co.uk");
    expect(collectionPausedForMs("category_collect", "amazon.co.uk")).toBe(30_000);

    vi.advanceTimersByTime(30_000);
    expect(collectionPausedForMs("category_collect", "amazon.co.uk")).toBe(0);

    // Half-open failure immediately re-opens the breaker.
    recordCollectionBlocked("category_collect", "amazon.co.uk", { retryAfterMs: 45_000 });
    expect(collectionPausedForMs("category_collect", "amazon.co.uk")).toBe(45_000);

    // A clean success clears the breaker state completely.
    recordCollectionSucceeded("category_collect", "amazon.co.uk");
    expect(collectionPausedForMs("category_collect", "amazon.co.uk")).toBe(0);
    expect(getCollectionBreakerStates()).toEqual([]);
  });
});
