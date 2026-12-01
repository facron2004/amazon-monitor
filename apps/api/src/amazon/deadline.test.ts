import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page } from "playwright";
import { boundedTimeoutMs, collectionDeadlineAt, collectionSaveReserveMs, hasCollectionBudget } from "./deadline.js";
import { CHALLENGE_DOM_SELECTOR, isAmazonRobotCheckText, waitForContentOrChallenge } from "./page-guards.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("collection time budget", () => {
  it("reserves part of the job timeout for the write phase", () => {
    // 10 minutes (the worker default) leaves 12% => 72s, inside the min/max window.
    expect(collectionSaveReserveMs(10 * 60_000)).toBe(72_000);
    // Short jobs still reserve the floor, so the pipeline is never starved.
    expect(collectionSaveReserveMs(30_000)).toBe(15_000);
    // Very long jobs stop growing the reserve past the cap.
    expect(collectionSaveReserveMs(60 * 60_000)).toBe(120_000);
    // No deadline configured => no reserve.
    expect(collectionSaveReserveMs(0)).toBe(0);
  });

  it("honours an explicit reserve override", () => {
    vi.stubEnv("AMAZON_COLLECT_SAVE_RESERVE_MS", "5000");
    expect(collectionSaveReserveMs(10 * 60_000)).toBe(5000);
  });

  it("places the soft deadline before the hard one", () => {
    expect(collectionDeadlineAt(1_000, 10 * 60_000)).toBe(1_000 + 600_000 - 72_000);
  });

  it("has no deadline when the worker runs without a timeout", () => {
    expect(collectionDeadlineAt(1_000, 0)).toBeUndefined();
    expect(collectionDeadlineAt(1_000, Number.POSITIVE_INFINITY)).toBeUndefined();
  });

  it("keeps starting work while budget remains and stops once the estimate no longer fits", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T10:00:00.000Z"));
    const deadlineAt = Date.now() + 10_000;

    expect(hasCollectionBudget(deadlineAt, 6_000)).toBe(true);
    // 20s of requested work does not fit into the 10s left.
    expect(hasCollectionBudget(deadlineAt, 20_000)).toBe(false);

    vi.setSystemTime(new Date("2026-11-30T10:00:11.000Z"));
    expect(hasCollectionBudget(deadlineAt)).toBe(false);
  });

  it("treats a missing deadline as unbounded so CLI collection is unchanged", () => {
    expect(hasCollectionBudget(undefined)).toBe(true);
    expect(hasCollectionBudget(undefined, Number.MAX_SAFE_INTEGER)).toBe(true);
  });

  it("clamps a navigation timeout to the remaining budget", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T10:00:00.000Z"));
    const deadlineAt = Date.now() + 5_000;

    // Far more budget than the configured timeout: keep the configured value.
    expect(boundedTimeoutMs(Date.now() + 600_000, 90_000)).toBe(90_000);
    // Less budget than the configured timeout: never wait past the deadline.
    expect(boundedTimeoutMs(deadlineAt, 90_000)).toBe(5_000);
    // A floor keeps a nearly-expired budget from producing a zero timeout.
    expect(boundedTimeoutMs(Date.now() + 10, 90_000)).toBe(2_000);
    // No deadline keeps the historical behaviour.
    expect(boundedTimeoutMs(undefined, 90_000)).toBe(90_000);
  });
});

interface FakePage {
  counts: Record<string, number>;
  timeouts: number[];
}

function createPageStub(state: FakePage): Page {
  return {
    locator(selector: string) {
      return {
        async count() {
          return state.counts[selector] ?? 0;
        }
      };
    },
    async waitForTimeout(ms: number) {
      state.timeouts.push(ms);
    }
  } as unknown as Page;
}

describe("waitForContentOrChallenge", () => {
  it("returns as soon as the content selector is present", async () => {
    const state: FakePage = { counts: { ".card": 3 }, timeouts: [] };
    await expect(waitForContentOrChallenge(createPageStub(state), ".card", 1000)).resolves.toBe("content");
    expect(state.timeouts).toEqual([]);
  });

  it("reports a challenge before waiting out the timeout", async () => {
    const state: FakePage = { counts: { [CHALLENGE_DOM_SELECTOR]: 1 }, timeouts: [] };
    await expect(waitForContentOrChallenge(createPageStub(state), ".card", 90_000)).resolves.toBe("challenge");
    // A gate page must not cost the full navigation timeout.
    expect(state.timeouts).toEqual([]);
  });

  it("times out when neither signal appears", async () => {
    vi.useFakeTimers();
    const state: FakePage = { counts: {}, timeouts: [] };
    const page = createPageStub(state);
    // The stub's waitForTimeout does not advance fake time, so the deadline check
    // must still terminate: run with a zero budget.
    await expect(waitForContentOrChallenge(page, ".card", 0)).resolves.toBe("timeout");
  });
});

describe("isAmazonRobotCheckText guard rails", () => {
  it("does not flag a Best Sellers page that happens to mention humans", () => {
    // Guards the pair requirement: a lone label must never classify as a gate.
    expect(isAmazonRobotCheckText("Best Sellers in Human Resources equipment")).toBe(false);
  });
});
