import { describe, expect, it } from "vitest";
import { runLimitedConcurrency } from "./concurrency.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("runLimitedConcurrency", () => {
  it("keeps results in input order regardless of completion order", async () => {
    const items = [30, 10, 20];
    const results = await runLimitedConcurrency(items, 3, async (ms) => {
      await new Promise((r) => setTimeout(r, ms));
      return ms * 2;
    });
    expect(results).toEqual([60, 20, 40]);
  });

  it("never runs more workers than the concurrency cap", async () => {
    let active = 0;
    let peak = 0;
    await runLimitedConcurrency(Array.from({ length: 40 }, (_, i) => i), 4, async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 1));
      active -= 1;
    });
    expect(peak).toBe(4);
    expect(active).toBe(0);
  });

  it("passes the original index to the worker", async () => {
    const seen: number[] = [];
    await runLimitedConcurrency(["a", "b", "c"], 2, async (_item, index) => {
      seen.push(index);
    });
    expect(seen.sort()).toEqual([0, 1, 2]);
  });

  it("returns an empty array without invoking the worker for empty input", async () => {
    let calls = 0;
    const results = await runLimitedConcurrency([], 4, async () => {
      calls += 1;
      return 1;
    });
    expect(results).toEqual([]);
    expect(calls).toBe(0);
  });

  it("clamps non-positive and fractional concurrency to at least one worker", async () => {
    for (const cap of [0, -3, 0.5]) {
      let active = 0;
      let peak = 0;
      const results = await runLimitedConcurrency([1, 2, 3], cap, async (n) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 1));
        active -= 1;
        return n;
      });
      expect(results).toEqual([1, 2, 3]);
      expect(peak).toBe(1);
    }
  });

  it("does not start more workers than there are items", async () => {
    let starts = 0;
    await runLimitedConcurrency([1, 2], 10, async () => {
      starts += 1;
      await new Promise((r) => setTimeout(r, 1));
    });
    expect(starts).toBe(2);
  });

  it("propagates a worker rejection", async () => {
    await expect(
      runLimitedConcurrency([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      })
    ).rejects.toThrow("boom");
  });

  it("drains the queue through the free lane while one worker is blocked", async () => {
    const gate = deferred<void>();
    const started: number[] = [];
    let active = 0;
    let peak = 0;
    const run = runLimitedConcurrency([0, 1, 2, 3, 4], 2, async (n) => {
      started.push(n);
      active += 1;
      peak = Math.max(peak, active);
      if (n === 0) await gate.promise;
      active -= 1;
      return n;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(started).toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBe(2);
    gate.resolve();
    expect(await run).toEqual([0, 1, 2, 3, 4]);
    expect(active).toBe(0);
  });

  it("handles a queue far larger than the recursion limit", async () => {
    const size = 20_000;
    const results = await runLimitedConcurrency(
      Array.from({ length: size }, (_, i) => i),
      3,
      async (n) => n + 1
    );
    expect(results.length).toBe(size);
    expect(results[0]).toBe(1);
    expect(results[size - 1]).toBe(size);
  });
});