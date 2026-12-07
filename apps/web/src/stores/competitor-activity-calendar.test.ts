import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { CompetitorPoolItem, ProductActivityCalendar } from "@amazon-monitor/shared";
import { competitorApi } from "../api-competitors";
import { useCompetitorStore } from "./competitor";

function competitor(asin: string): CompetitorPoolItem {
  return { id: 7, asin } as CompetitorPoolItem;
}

/**
 * "活动日历" used to fire `competitorApi.competitorTimeline()` with no catch.
 * The drawer opens first (so `selectedCompetitorAsin` is already set), which
 * means a failed request surfaced as an unhandled promise rejection in the
 * console and an empty calendar panel — no toast, no error banner, nothing the
 * user could act on.
 */
describe("competitor activity calendar", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
  });

  it("reports a failed timeline request through the store error channel", async () => {
    vi.spyOn(competitorApi, "competitorTimeline").mockRejectedValue(new Error("timeline unavailable"));
    const setError = vi.fn();
    const store = useCompetitorStore();

    // Must resolve (not reject): App.vue wires this to a DOM event, and an
    // `emit` handler's rejection is unhandled by design.
    await expect(store.openProductActivityCalendar(competitor("B0CAL1"), "2026-12-05", setError)).resolves.toBeUndefined();

    expect(setError).toHaveBeenCalledTimes(1);
    expect(setError).toHaveBeenCalledWith("timeline unavailable");
    // The drawer still opens, it just has no calendar to draw.
    expect(store.selectedCompetitorAsin).toBe("B0CAL1");
    expect(store.productActivityCalendar).toBeNull();
  });

  it("stores the calendar and stays quiet on success", async () => {
    const calendar = { asin: "B0CAL2", entries: [] } as unknown as ProductActivityCalendar;
    const timeline = vi.spyOn(competitorApi, "competitorTimeline").mockResolvedValue(calendar);
    const setError = vi.fn();
    const store = useCompetitorStore();

    await store.openProductActivityCalendar(competitor("B0CAL2"), "2026-12-05", setError);

    expect(timeline).toHaveBeenCalledWith(7, { date: "2026-12-05", limitDays: 30 });
    expect(store.productActivityCalendar).toEqual(calendar);
    expect(setError).not.toHaveBeenCalled();
  });
});
