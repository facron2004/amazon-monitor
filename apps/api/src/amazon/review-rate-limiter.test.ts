import { describe, expect, it, vi } from "vitest";
import { ReviewRequestPacer } from "./review-rate-limiter.js";

function controlledClock(startAt = 1_000_000) {
  let current = startAt;
  return {
    now: () => current,
    advance(ms: number) {
      current += ms;
    }
  };
}

describe("ReviewRequestPacer", () => {
  it("spaces concurrent slots at least the minimum interval apart", async () => {
    const clock = controlledClock();
    const waits: number[] = [];
    const pacer = new ReviewRequestPacer({
      minIntervalMs: () => 8_000,
      jitterMs: () => 0,
      now: clock.now,
      sleep: async (ms) => {
        waits.push(ms);
      }
    });

    await Promise.all([pacer.waitForSlot(), pacer.waitForSlot(), pacer.waitForSlot()]);

    // Slot reservations serialize: slots at t0, t0+8000, t0+16000. The clock
    // never advances, so the back-to-back waits handed to sleep are exactly
    // the two spacings (the immediate first slot does not sleep at all).
    expect(waits).toEqual([8_000, 16_000]);
  });

  it("applies bounded jitter on top of the minimum interval", async () => {
    const clock = controlledClock();
    const waits: number[] = [];
    const pacer = new ReviewRequestPacer({
      minIntervalMs: () => 8_000,
      jitterMs: () => 2_000,
      now: clock.now,
      random: () => 0.5,
      sleep: async (ms) => {
        waits.push(ms);
      }
    });

    await Promise.all([pacer.waitForSlot(), pacer.waitForSlot()]);

    // First slot: idle pacer → earliest = now, wait = jitter (0.5*2000 =
    // 1000). Second slot: earliest = 8000 + 1000 (previous slot reservation
    // incl. its jitter), plus its own jitter 1000 → wait 10 000.
    expect(waits).toEqual([1_000, 10_000]);
  });

  it("does not wait when the pacer has been idle longer than the interval", async () => {
    const clock = controlledClock();
    const waits: number[] = [];
    const pacer = new ReviewRequestPacer({
      minIntervalMs: () => 8_000,
      jitterMs: () => 0,
      now: clock.now,
      sleep: async (ms) => {
        waits.push(ms);
      }
    });
    await pacer.waitForSlot();
    expect(waits).toEqual([]);

    clock.advance(20_000);
    await pacer.waitForSlot();
    expect(waits).toEqual([]);
  });

  it("rejects the wait when the signal is already aborted", async () => {
    const pacer = new ReviewRequestPacer({
      minIntervalMs: () => 60_000,
      jitterMs: () => 0,
      now: () => 0,
      sleep: async () => undefined
    });
    const controller = new AbortController();
    controller.abort();

    await expect(pacer.waitForSlot(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects cancelled active and queued waits while leaving the original slot for live work", async () => {
    vi.useFakeTimers();
    try {
      const pacer = new ReviewRequestPacer({ minIntervalMs: () => 8_000, jitterMs: () => 0 });
      const active = new AbortController();
      const queued = new AbortController();
      await pacer.waitForSlot();
      const activeResult = expect(pacer.waitForSlot(active.signal)).rejects.toMatchObject({ name: "AbortError" });
      const queuedResult = expect(pacer.waitForSlot(queued.signal)).rejects.toMatchObject({ name: "AbortError" });
      const started = vi.fn();
      const live = pacer.waitForSlot().then(started);

      await vi.advanceTimersByTimeAsync(1_000);
      queued.abort();
      await queuedResult;
      active.abort();
      await activeResult;

      await vi.advanceTimersByTimeAsync(6_999);
      expect(started).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await live;
      expect(started).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a block penalty applied during an abandoned wait", async () => {
    vi.useFakeTimers();
    try {
      const pacer = new ReviewRequestPacer({ minIntervalMs: () => 8_000, jitterMs: () => 0, blockPenaltyMs: () => 30_000 });
      await pacer.waitForSlot();
      const controller = new AbortController();
      const cancelled = expect(pacer.waitForSlot(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
      const started = vi.fn();
      const live = pacer.waitForSlot().then(started);

      await vi.advanceTimersByTimeAsync(1_000);
      pacer.noteBlock();
      controller.abort();
      await cancelled;

      await vi.advanceTimersByTimeAsync(29_999);
      expect(started).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await live;
      expect(started).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("noteBlock pushes all future slots out by the adaptive penalty", async () => {
    const clock = controlledClock();
    const waits: number[] = [];
    const pacer = new ReviewRequestPacer({
      minIntervalMs: () => 8_000,
      jitterMs: () => 0,
      blockPenaltyMs: () => 30_000,
      now: clock.now,
      sleep: async (ms) => {
        waits.push(ms);
        clock.advance(ms);
      }
    });

    // A block arrives at t0: the next slot must wait at least 30s, not 0s.
    pacer.noteBlock();
    await pacer.waitForSlot();
    expect(waits).toEqual([30_000]);

    // Repeated blocks extend the penalty monotonically (max of now+penalty
    // and the already-reserved next slot).
    waits.length = 0;
    pacer.noteBlock();
    await pacer.waitForSlot();
    expect(waits[0]).toBeGreaterThanOrEqual(30_000);
  });

  it("supports escalating noteBlock(retryAfterMs?), cooldownRemainingMs, and recordSuccess", () => {
    const clock = controlledClock();
    const pacer = new ReviewRequestPacer({
      minIntervalMs: () => 8_000,
      jitterMs: () => 0,
      blockPenaltyMs: () => 30_000,
      now: clock.now
    });

    expect(pacer.cooldownRemainingMs()).toBe(0);
    pacer.noteBlock();
    expect(pacer.cooldownRemainingMs()).toBe(30_000);
    pacer.noteBlock();
    expect(pacer.cooldownRemainingMs()).toBe(60_000);
    pacer.noteBlock(150_000);
    expect(pacer.cooldownRemainingMs()).toBe(150_000);

    pacer.recordSuccess();
    expect(pacer.cooldownRemainingMs()).toBe(0);
  });
});
