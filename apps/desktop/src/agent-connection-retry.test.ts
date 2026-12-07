import { describe, expect, it } from "vitest";
import { retryAgentConnectionSync } from "./agent-connection-retry.js";

function noSleep(): Promise<void> {
  return Promise.resolve();
}

describe("retryAgentConnectionSync", () => {
  it("stops as soon as an attempt reports the connection is settled", async () => {
    const seen: number[] = [];
    const outcome = await retryAgentConnectionSync({
      attempts: 20,
      delayMs: 500,
      sleep: noSleep,
      attempt: async (index) => {
        seen.push(index);
        return index === 2;
      }
    });
    expect(outcome).toBe("settled");
    expect(seen).toEqual([0, 1, 2]);
  });

  it("retries past a throwing attempt instead of escaping the loop", async () => {
    let calls = 0;
    const outcome = await retryAgentConnectionSync({
      attempts: 3,
      delayMs: 1,
      sleep: noSleep,
      attempt: async () => {
        calls += 1;
        if (calls === 1) throw new Error("IPC not ready");
        return false;
      }
    });
    expect(outcome).toBe("exhausted");
    expect(calls).toBe(3);
  });

  it("cancels between attempts so quitting does not wait out the whole budget", async () => {
    let attempts = 0;
    let cancelled = false;
    const outcome = await retryAgentConnectionSync({
      attempts: 20,
      delayMs: 500,
      sleep: async () => {
        // Simulate the app quitting during the first sleep.
        cancelled = true;
      },
      shouldCancel: () => cancelled,
      attempt: async () => {
        attempts += 1;
        return false;
      }
    });
    expect(outcome).toBe("cancelled");
    expect(attempts).toBe(0);
  });

  it("does not sleep or attempt when already cancelled", async () => {
    let slept = 0;
    const outcome = await retryAgentConnectionSync({
      attempts: 5,
      delayMs: 500,
      sleep: async () => {
        slept += 1;
      },
      shouldCancel: () => true,
      attempt: async () => true
    });
    expect(outcome).toBe("cancelled");
    expect(slept).toBe(0);
  });
});
