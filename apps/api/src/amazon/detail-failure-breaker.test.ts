import { afterEach, describe, expect, it, vi } from "vitest";
import { DetailFailureBreaker, detailFailureLimit } from "./detail-failure-breaker.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("detail failure breaker", () => {
  it("trips only after the configured number of consecutive failures", () => {
    const breaker = new DetailFailureBreaker(3);

    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.isTripped).toBe(false);
    expect(breaker.recordFailure()).toBe(true);
    expect(breaker.isTripped).toBe(true);
    expect(breaker.failures).toBe(3);
    // Already tripped: later failures are no-ops.
    expect(breaker.recordFailure()).toBe(false);
  });

  it("is reset by a single successful read so an isolated failure never trips it", () => {
    const breaker = new DetailFailureBreaker(2);

    breaker.recordFailure();
    breaker.recordSuccess();
    breaker.recordFailure();
    expect(breaker.isTripped).toBe(false);
    expect(breaker.failures).toBe(1);
    breaker.recordFailure();
    expect(breaker.isTripped).toBe(true);
  });

  it("can be disabled with a limit of zero", () => {
    const breaker = new DetailFailureBreaker(0);
    for (let index = 0; index < 50; index += 1) {
      expect(breaker.recordFailure()).toBe(false);
    }
    expect(breaker.isTripped).toBe(false);
  });

  it("reads its limit from the environment", () => {
    expect(detailFailureLimit()).toBe(5);
    vi.stubEnv("AMAZON_COLLECT_DETAIL_FAILURE_LIMIT", "2");
    expect(detailFailureLimit()).toBe(2);
    vi.stubEnv("AMAZON_COLLECT_DETAIL_FAILURE_LIMIT", "0");
    expect(detailFailureLimit()).toBe(0);
    // Out-of-range values are clamped.
    vi.stubEnv("AMAZON_COLLECT_DETAIL_FAILURE_LIMIT", "9999");
    expect(detailFailureLimit()).toBe(100);
  });
});
