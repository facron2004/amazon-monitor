import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { reportsApi } from "../api-reports";
import type { CategoryReportResponse, DailyReportResponse, PeriodInsightReportResponse } from "../api-types";
import { useReportsStore } from "./reports";

beforeEach(() => {
  setActivePinia(createPinia());
  vi.restoreAllMocks();
});

function mockReportReads(): void {
  vi.spyOn(reportsApi, "daily").mockResolvedValue({ markdown: "# Daily" } as unknown as DailyReportResponse);
  vi.spyOn(reportsApi, "category").mockResolvedValue({ markdown: "# Category" } as unknown as CategoryReportResponse);
  vi.spyOn(reportsApi, "periodInsight").mockResolvedValue({ markdown: "# Weekly" } as unknown as PeriodInsightReportResponse);
  vi.spyOn(reportsApi, "archive").mockRejectedValue(new Error("archive unavailable"));
  vi.spyOn(reportsApi, "readiness").mockRejectedValue(new Error("readiness unavailable"));
  vi.spyOn(reportsApi, "history").mockRejectedValue(new Error("history unavailable"));
  vi.spyOn(reportsApi, "periodArchive").mockRejectedValue(new Error("period archive unavailable"));
  vi.spyOn(reportsApi, "periodHistory").mockRejectedValue(new Error("period history unavailable"));
}

describe("reports workspace partial failures", () => {
  it("keeps core reports readable when secondary panels fail", async () => {
    mockReportReads();
    const store = useReportsStore();
    await expect(store.loadWorkspace("2026-12-07", "weekly")).resolves.toBeUndefined();
    expect(store.dailyReport?.markdown).toBe("# Daily");
    expect(store.categoryReport?.markdown).toBe("# Category");
    expect(store.periodInsightReport?.markdown).toBe("# Weekly");
    expect(store.workspaceWarnings).toHaveLength(5);
    expect(store.workspaceWarnings.join("\n")).toContain("日报归档加载失败");
  });

  it("keeps the period insight when archive and history fail", async () => {
    vi.spyOn(reportsApi, "periodInsight").mockResolvedValue({ markdown: "# Monthly" } as unknown as PeriodInsightReportResponse);
    vi.spyOn(reportsApi, "periodArchive").mockRejectedValue(new Error("archive unavailable"));
    vi.spyOn(reportsApi, "periodHistory").mockRejectedValue(new Error("history unavailable"));
    const store = useReportsStore();
    await expect(store.loadPeriodWorkspace("2026-12-07", "monthly")).resolves.toBeUndefined();
    expect(store.periodInsightReport?.markdown).toBe("# Monthly");
    expect(store.workspaceWarnings).toHaveLength(2);
  });
});
