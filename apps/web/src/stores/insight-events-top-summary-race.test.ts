import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { InsightEvent } from "@amazon-monitor/shared";
import { insightEventApi } from "../api-insight-events";
import { useInsightEventsStore } from "./insightEvents";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function event(id: string): InsightEvent {
  return { id } as InsightEvent;
}

const EMPTY_FILTER_OPTIONS = { marketplaces: [], categoryNames: [], brands: [], assignees: [] };

/**
 * `setTopSummaryFilter` / `clearTopSummaryFilters` refetch the top summary
 * without an AbortSignal. Picking two filters in a row left two requests in
 * flight: the late (stale) one repainted the list for the previous filter value
 * and its `finally` cleared `topSummaryLoading` while the newer request was
 * still running.
 */
describe("top summary filter race", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    vi.spyOn(insightEventApi, "fetchTopInsightFilterOptions").mockResolvedValue(EMPTY_FILTER_OPTIONS);
  });

  it("lets only the newest filter's response paint the list", async () => {
    const brandA = deferred<InsightEvent[]>();
    const brandB = deferred<InsightEvent[]>();
    vi.spyOn(insightEventApi, "fetchTopInsights")
      .mockImplementationOnce(() => brandA.promise)
      .mockImplementationOnce(() => brandB.promise);
    const store = useInsightEventsStore();
    store.topSummaryDate = "2026-12-05";

    const staleLoad = store.setTopSummaryFilter("brand", "BrandA");
    const latestLoad = store.setTopSummaryFilter("brand", "BrandB");

    brandB.resolve([event("brand-b")]);
    await latestLoad;
    expect(store.topSummary).toEqual([event("brand-b")]);
    expect(store.topSummaryLoading).toBe(false);

    brandA.resolve([event("brand-a")]);
    await staleLoad;
    expect(store.topSummary).toEqual([event("brand-b")]);
  });

  it("does not let a superseded request clear the loading flag early", async () => {
    const brandA = deferred<InsightEvent[]>();
    const brandB = deferred<InsightEvent[]>();
    vi.spyOn(insightEventApi, "fetchTopInsights")
      .mockImplementationOnce(() => brandA.promise)
      .mockImplementationOnce(() => brandB.promise);
    const store = useInsightEventsStore();
    store.topSummaryDate = "2026-12-05";

    const staleLoad = store.setTopSummaryFilter("brand", "BrandA");
    const latestLoad = store.setTopSummaryFilter("brand", "BrandB");
    expect(store.topSummaryLoading).toBe(true);

    // The older request settles first: loading must stay on.
    brandA.resolve([event("brand-a")]);
    await staleLoad;
    expect(store.topSummaryLoading).toBe(true);

    brandB.resolve([event("brand-b")]);
    await latestLoad;
    expect(store.topSummaryLoading).toBe(false);
  });

  it("ignores an error raised by a superseded filter request", async () => {
    const brandA = deferred<InsightEvent[]>();
    const brandB = deferred<InsightEvent[]>();
    vi.spyOn(insightEventApi, "fetchTopInsights")
      .mockImplementationOnce(() => brandA.promise)
      .mockImplementationOnce(() => brandB.promise);
    const store = useInsightEventsStore();
    store.topSummaryDate = "2026-12-05";

    const staleLoad = store.setTopSummaryFilter("brand", "BrandA");
    const latestLoad = store.setTopSummaryFilter("brand", "BrandB");

    brandB.resolve([event("brand-b")]);
    await latestLoad;

    brandA.reject(new Error("stale top summary failed"));
    await staleLoad;

    expect(store.error).toBe("");
    expect(store.topSummary).toEqual([event("brand-b")]);
  });

  it("reports an error from the current filter request", async () => {
    vi.spyOn(insightEventApi, "fetchTopInsights").mockRejectedValue(new Error("top summary failed"));
    const store = useInsightEventsStore();
    store.topSummaryDate = "2026-12-05";

    await store.setTopSummaryFilter("marketplace", "amazon.de");

    expect(store.error).toBe("top summary failed");
    expect(store.topSummary).toEqual([]);
    expect(store.topSummaryLoading).toBe(false);
  });

  it("clearing filters also only applies the newest response", async () => {
    const withFilters = deferred<InsightEvent[]>();
    const cleared = deferred<InsightEvent[]>();
    vi.spyOn(insightEventApi, "fetchTopInsights")
      .mockImplementationOnce(() => withFilters.promise)
      .mockImplementationOnce(() => cleared.promise);
    const store = useInsightEventsStore();
    store.topSummaryDate = "2026-12-05";

    const staleLoad = store.setTopSummaryFilter("brand", "BrandA");
    const latestLoad = store.clearTopSummaryFilters();

    cleared.resolve([event("cleared")]);
    await latestLoad;
    withFilters.resolve([event("filtered")]);
    await staleLoad;

    expect(store.topSummary).toEqual([event("cleared")]);
    expect(store.topSummaryFilters.brand).toBe("");
  });
});
