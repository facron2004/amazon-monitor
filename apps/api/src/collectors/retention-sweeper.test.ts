import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startRetentionSweeper } from "./retention-sweeper.js";

describe("retention sweeper", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (overrides: Partial<Parameters<typeof startRetentionSweeper>[0]> = {}) => {
    const pruneLogs = vi.fn(() => 3);
    const pruneScreenshots = vi.fn(async () => ({ deleted: 2, freedBytes: 2048 }));
    const onResult = vi.fn();
    const stop = startRetentionSweeper({
      logDays: 180,
      screenshotDays: 30,
      intervalMs: 3_600_000,
      pruneLogs,
      pruneScreenshots,
      onResult,
      ...overrides
    });
    return { stop, pruneLogs, pruneScreenshots, onResult };
  };

  it("sweeps immediately and on every interval", async () => {
    const { stop, pruneLogs, pruneScreenshots, onResult } = setup();

    await vi.advanceTimersByTimeAsync(0);
    expect(pruneLogs).toHaveBeenCalledWith(180);
    expect(pruneScreenshots).toHaveBeenCalledWith(30);
    expect(onResult).toHaveBeenLastCalledWith({ deletedLogs: 3, deletedScreenshots: 2, freedBytes: 2048 });

    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(pruneLogs).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(pruneLogs).toHaveBeenCalledTimes(2);
  });

  it("stays idle when the interval is disabled", async () => {
    const { pruneLogs } = setup({ intervalMs: 0 });
    await vi.advanceTimersByTimeAsync(7_200_000);
    expect(pruneLogs).not.toHaveBeenCalled();
  });

  it("skips database pruning when stopped during screenshot cleanup", async () => {
    let finishScreenshots!: (result: { deleted: number; freedBytes: number }) => void;
    const screenshots = new Promise<{ deleted: number; freedBytes: number }>((resolve) => {
      finishScreenshots = resolve;
    });
    const { stop, pruneLogs, onResult } = setup({ pruneScreenshots: () => screenshots });
    stop();
    finishScreenshots({ deleted: 0, freedBytes: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(pruneLogs).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });

  it("prunes snapshots only when a positive window is configured", async () => {
    const pruneSnapshots = vi.fn(() => 5);
    const pruneCategorySnapshots = vi.fn(() => 4);
    const onResult = vi.fn();
    const { stop } = setup({
      snapshotDays: 60,
      categorySnapshotDays: 0,
      pruneSnapshots,
      pruneCategorySnapshots,
      onResult
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(pruneSnapshots).toHaveBeenCalledWith(60);
    expect(pruneCategorySnapshots).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenLastCalledWith(
      expect.objectContaining({ deletedSnapshots: 5 })
    );
    expect(onResult).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ deletedCategorySnapshots: expect.any(Number) })
    );
    stop();
  });

  it("reports failures instead of throwing", async () => {
    const onError = vi.fn();
    const { pruneLogs } = setup({
      onError,
      pruneScreenshots: async () => {
        throw new Error("disk busy");
      }
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
    expect(pruneLogs).not.toHaveBeenCalled();
  });
});
