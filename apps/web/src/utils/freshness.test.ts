import { describe, expect, it } from "vitest";
import type { CollectionFreshness } from "@amazon-monitor/shared";
import { isConfiguredFreshness } from "./freshness";

function freshness(configured?: boolean): CollectionFreshness {
  return {
    taskType: "keyword",
    lastCompletedAt: null,
    lastStartedAt: null,
    lastStatus: null,
    dataSource: null,
    lastSyncedAt: null,
    syncStatus: null,
    syncError: null,
    configured,
    totalJobs: 0,
    failedJobs: 0
  };
}

describe("freshness configuration scope", () => {
  it("excludes explicitly unconfigured sources from the aggregate", () => {
    expect(isConfiguredFreshness(freshness(false))).toBe(false);
  });

  it("keeps configured sources and legacy responses without the flag", () => {
    expect(isConfiguredFreshness(freshness(true))).toBe(true);
    expect(isConfiguredFreshness(freshness())).toBe(true);
  });
});
