import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RequestPacer,
  getCollectorPacerDiagnostics,
  jitteredDelayMs,
  resetSharedCategoryRequestPacer,
  resetSharedDetailRequestPacer,
  resetSharedSearchRequestPacer,
  sharedCategoryRequestPacer,
  sharedDetailRequestPacer,
  sharedSearchRequestPacer
} from "./request-pacer.js";
import { resetSharedReviewRequestPacer, sharedReviewRequestPacer } from "./review-rate-limiter.js";

function controlledClock(startAt = 1_000_000) {
  let current = startAt;
  return {
    now: () => current,
    advance(ms: number) {
      current += ms;
    }
  };
}

describe("RequestPacer", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetSharedSearchRequestPacer();
    resetSharedCategoryRequestPacer();
    resetSharedDetailRequestPacer();
    resetSharedReviewRequestPacer();
  });

  it("serializes concurrent slots with minimum spacing and bounded jitter", async () => {
    const clock = controlledClock();
    const waits: number[] = [];
    const pacer = new RequestPacer({
      minIntervalMs: () => 2_000,
      jitterMs: () => 1_000,
      now: clock.now,
      random: () => 0.5,
      sleep: async (ms) => {
        waits.push(ms);
      }
    });

    await Promise.all([pacer.waitForSlot(), pacer.waitForSlot(), pacer.waitForSlot()]);

    expect(waits).toEqual([500, 3_000, 5_500]);
  });

  it("escalates block penalties exponentially up to a cap and resets on recordSuccess", async () => {
    const clock = controlledClock();
    const pacer = new RequestPacer({
      minIntervalMs: () => 1_000,
      jitterMs: () => 0,
      blockPenaltyMs: () => 1_000,
      now: clock.now,
      sleep: async (ms) => {
        clock.advance(ms);
      }
    });

    pacer.noteBlock();
    expect(pacer.cooldownRemainingMs()).toBe(1_000);
    expect(pacer.getDiagnostics().consecutiveBlocks).toBe(1);

    pacer.noteBlock();
    expect(pacer.cooldownRemainingMs()).toBe(2_000);
    expect(pacer.getDiagnostics().consecutiveBlocks).toBe(2);

    pacer.noteBlock();
    expect(pacer.cooldownRemainingMs()).toBe(4_000);

    pacer.noteBlock();
    expect(pacer.cooldownRemainingMs()).toBe(8_000);

    // Default cap is 8x base penalty.
    pacer.noteBlock();
    expect(pacer.cooldownRemainingMs()).toBe(8_000);
    expect(pacer.getDiagnostics().consecutiveBlocks).toBe(5);

    pacer.recordSuccess();
    expect(pacer.cooldownRemainingMs()).toBe(0);
    expect(pacer.getDiagnostics().consecutiveBlocks).toBe(0);

    pacer.noteBlock();
    expect(pacer.cooldownRemainingMs()).toBe(1_000);
  });

  it("honours an explicit Retry-After duration when longer than escalated backoff", () => {
    const clock = controlledClock();
    const pacer = new RequestPacer({
      minIntervalMs: () => 1_000,
      jitterMs: () => 0,
      blockPenaltyMs: () => 5_000,
      now: clock.now
    });

    pacer.noteBlock(45_000);
    expect(pacer.cooldownRemainingMs()).toBe(45_000);

    // Shorter subsequent hint never shrinks the existing cooldown window.
    pacer.noteBlock(2_000);
    expect(pacer.cooldownRemainingMs()).toBe(45_000);

    clock.advance(20_000);
    expect(pacer.cooldownRemainingMs()).toBe(25_000);
  });

  it("applies symmetric jitter via jitteredDelayMs", () => {
    expect(jitteredDelayMs(0, 0.2)).toBe(0);
    expect(jitteredDelayMs(-100, 0.2)).toBe(0);
    expect(jitteredDelayMs(1_000, 0, () => 0)).toBe(1_000);
    expect(jitteredDelayMs(1_000, 0.2, () => 0)).toBe(800);
    expect(jitteredDelayMs(1_000, 0.2, () => 0.5)).toBe(1_000);
    expect(jitteredDelayMs(1_000, 0.2, () => 1)).toBe(1_200);
  });

  it("exposes shared pacers and aggregated diagnostics across all collector surfaces", () => {
    vi.stubEnv("AMAZON_SEARCH_MIN_REQUEST_INTERVAL_MS", "2500");
    vi.stubEnv("AMAZON_CATEGORY_MIN_REQUEST_INTERVAL_MS", "3500");
    vi.stubEnv("AMAZON_DETAIL_MIN_REQUEST_INTERVAL_MS", "450");
    vi.stubEnv("AMAZON_REVIEW_MIN_REQUEST_INTERVAL_MS", "8500");

    sharedSearchRequestPacer().noteBlock(10_000);
    sharedCategoryRequestPacer();
    sharedDetailRequestPacer();
    sharedReviewRequestPacer().noteBlock(20_000);

    const diagnostics = getCollectorPacerDiagnostics();
    expect(diagnostics.search.minIntervalMs).toBe(2_500);
    expect(diagnostics.search.consecutiveBlocks).toBe(1);
    expect(diagnostics.search.cooldownRemainingMs).toBeGreaterThan(0);
    expect(diagnostics.category.minIntervalMs).toBe(3_500);
    expect(diagnostics.detail.minIntervalMs).toBe(450);
    expect(diagnostics.review.minIntervalMs).toBe(8_500);
    expect(diagnostics.review.consecutiveBlocks).toBe(1);
  });
});
