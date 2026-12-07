import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { PeriodReportArchive } from "@amazon-monitor/shared";
import { reportsApi } from "../api-reports";
import type { PeriodInsightReportResponse } from "../api-types";
import { useReportsStore } from "./reports";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function periodReport(title: string): PeriodInsightReportResponse {
  return { title } as unknown as PeriodInsightReportResponse;
}

function periodArchive(title: string): PeriodReportArchive {
  return { title } as unknown as PeriodReportArchive;
}

/**
 * The period workspace writes four fields (insight report + archive + history +
 * total) in one shot. A stale response therefore doesn't produce a half-updated
 * panel — it rolls the whole period block back to the period the user has left.
 */
describe("reports period workspace race", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
  });

  it("drops a superseded period response", async () => {
    const monthlyInsight = deferred<PeriodInsightReportResponse>();
    const weeklyInsight = deferred<PeriodInsightReportResponse>();
    const insight = vi
      .spyOn(reportsApi, "periodInsight")
      .mockImplementationOnce(() => monthlyInsight.promise)
      .mockImplementationOnce(() => weeklyInsight.promise);
    const archive = vi
      .spyOn(reportsApi, "periodArchive")
      .mockImplementation(async (_endDate, period) => periodArchive(`${period} archive`));
    vi.spyOn(reportsApi, "periodHistory").mockImplementation(async (period) => ({
      items: [periodArchive(`${period} history`)],
      total: period === "monthly" ? 9 : 4,
      limit: 30,
      offset: 0
    }));
    const store = useReportsStore();

    const staleLoad = store.loadPeriodWorkspace("2026-12-05", "monthly");
    const latestLoad = store.loadPeriodWorkspace("2026-12-05", "weekly");
    expect(insight).toHaveBeenNthCalledWith(1, { date: "2026-12-05", period: "monthly" });
    expect(insight).toHaveBeenNthCalledWith(2, { date: "2026-12-05", period: "weekly" });

    // The newest switch lands first.
    weeklyInsight.resolve(periodReport("weekly insight"));
    await latestLoad;
    expect(store.periodHistoryTotal).toBe(4);

    // Then the stale one arrives — every field must stay on the weekly period.
    monthlyInsight.resolve(periodReport("monthly insight"));
    await staleLoad;

    expect(store.periodInsightReport).toEqual(periodReport("weekly insight"));
    expect(store.periodArchive).toEqual(periodArchive("weekly archive"));
    expect(store.periodHistory).toEqual([periodArchive("weekly history")]);
    expect(store.periodHistoryTotal).toBe(4);
    expect(archive).toHaveBeenCalledTimes(2);
  });
});
