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
