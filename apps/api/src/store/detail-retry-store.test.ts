import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createDetailRetryHooks } from "../amazon/detail-retry.js";
import { createStore, initSchema } from "../store.js";

describe("detail retry store", () => {
  it("records each failure in one statement and checks for a recovery row before writing in SQLite", () => {
    const db = new DatabaseSync(":memory:");
    vi.stubEnv("AMAZON_DETAIL_RETRY_FAILURES", "2");
    vi.stubEnv("AMAZON_DETAIL_RETRY_COOLDOWN_HOURS", "1");
    try {
      initSchema(db);
      const store = createStore(db);
      const hooks = createDetailRetryHooks(store, { orgId: 1 });
      const marketplace = "amazon.com";
      const asin = "B0RETRY004";
      const prepare = vi.spyOn(db, "prepare");

      hooks.recordFailure(asin, marketplace, "first failure");
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(store.getDetailRetryState(1, marketplace, asin)).toMatchObject({
        consecutiveFailures: 1, nextRetryAt: null, lastError: "first failure"
      });
      prepare.mockClear();
      hooks.recordFailure(asin, marketplace, "second failure");
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(hooks.shouldSkip(asin, marketplace)).toContain("after 2 failure(s)");
      expect(createDetailRetryHooks(store, { orgId: 1, forceRefresh: true }).shouldSkip(asin, marketplace)).toBeNull();

      prepare.mockClear();
      hooks.recordSuccess(asin, marketplace);
      expect(store.getDetailRetryState(1, marketplace, asin)).toMatchObject({
        consecutiveFailures: 0, nextRetryAt: null, lastError: null, recoveredCount: 1
      });
      prepare.mockClear();
      hooks.recordSuccess("B0MISSING1", marketplace);
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(prepare.mock.calls[0][0]).toContain("SELECT 1");
      expect(store.getDetailRetryState(1, marketplace, "B0MISSING1")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      db.close();
    }
  });

  it("counts failures, stores the cooldown and clears on success", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    try {
      const store = createStore(db);
      expect(store.getDetailRetryState(1, "amazon.com", "B0RETRY001")).toBeNull();

      store.recordDetailFailure({ orgId: 1, marketplace: "amazon.com", asin: "B0RETRY001", error: "timeout" });
      expect(store.getDetailRetryState(1, "amazon.com", "B0RETRY001")).toMatchObject({
        consecutiveFailures: 1,
        lastError: "timeout",
        nextRetryAt: null
      });

      const future = new Date(Date.now() + 3_600_000).toISOString();
      store.recordDetailFailure({
        orgId: 1,
        marketplace: "amazon.com",
        asin: "B0RETRY001",
        error: "timeout again",
        nextRetryAt: future
      });
      const state = store.getDetailRetryState(1, "amazon.com", "B0RETRY001");
      expect(state).toMatchObject({ consecutiveFailures: 2, lastError: "timeout again", nextRetryAt: future });

      // Another ASIN and another organization are independent.
      expect(store.getDetailRetryState(1, "amazon.com", "B0RETRY002")).toBeNull();
      expect(store.getDetailRetryState(2, "amazon.com", "B0RETRY001")).toBeNull();

      // Listing can filter to only the rows still inside their cooldown window.
      store.recordDetailFailure({ orgId: 1, marketplace: "amazon.com", asin: "B0RETRY003", error: "no cooldown" });
      const all = store.listDetailRetryStates({ orgId: 1, limit: 10 });
      expect(all.map((row) => row.asin).sort()).toEqual(["B0RETRY001", "B0RETRY003"]);
      const cooling = store.listDetailRetryStates({ orgId: 1, coolingDownOnly: true, limit: 10 });
      expect(cooling.map((row) => row.asin)).toEqual(["B0RETRY001"]);

      // A success after failures keeps the row and counts the recovery.
      expect(store.markDetailRetryRecovered(1, "amazon.com", "B0RETRY001")).toBe(true);
      expect(store.getDetailRetryState(1, "amazon.com", "B0RETRY001")).toMatchObject({
        consecutiveFailures: 0,
        nextRetryAt: null,
        lastError: null,
        recoveredCount: 1
      });
      expect(store.getDetailRetryState(1, "amazon.com", "B0RETRY001")?.lastRecoveredAt).toBeTruthy();
      expect(store.markDetailRetryRecovered(1, "amazon.com", "B0MISSING1")).toBe(false);

      store.clearDetailRetryState(1, "amazon.com", "B0RETRY001");
      expect(store.getDetailRetryState(1, "amazon.com", "B0RETRY001")).toBeNull();
    } finally {
      db.close();
    }
  });
});
