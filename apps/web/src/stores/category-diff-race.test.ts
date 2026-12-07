import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { CategorySnapshotDiffResponse } from "@amazon-monitor/shared";
import { categoryApi } from "../api-categories";
import { useCategoryStore } from "./category";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * The compare-date selector re-issues the diff request on every change. Only the
 * newest request may write the diff state: the failure path used to be
 * unguarded, so a stale request that errored wiped a diff a newer request had
 * already rendered successfully and replaced it with an error banner.
 */
describe("category diff race", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
  });

  it("keeps the newest diff when a superseded request fails afterwards", async () => {
    const stale = deferred<CategorySnapshotDiffResponse>();
    const fresh = deferred<CategorySnapshotDiffResponse>();
    vi.spyOn(categoryApi, "categoryDiff")
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise);
    const store = useCategoryStore();
    store.selectedCategoryId = 7;
    store.categoryDataDate = "2026-12-05";

    const staleLoad = store.loadCategoryDiff("2026-12-01");
    const freshLoad = store.loadCategoryDiff("2026-11-30");

    const freshDiff = { fromDate: "2026-12-05", toDate: "2026-11-30" } as unknown as CategorySnapshotDiffResponse;
    fresh.resolve(freshDiff);
    await freshLoad;
    expect(store.categoryDiff).toStrictEqual(freshDiff);
    expect(store.categoryDiffLoading).toBe(false);

    stale.reject(new Error("HTTP 500"));
    await staleLoad;
    expect(store.categoryDiff).toStrictEqual(freshDiff);
    expect(store.categoryDiffError).toBe("");
  });

  it("keeps the loading flag while the newer diff request is still running", async () => {
    const stale = deferred<CategorySnapshotDiffResponse>();
    const fresh = deferred<CategorySnapshotDiffResponse>();
    vi.spyOn(categoryApi, "categoryDiff")
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise);
    const store = useCategoryStore();
    store.selectedCategoryId = 7;
    store.categoryDataDate = "2026-12-05";

    const staleLoad = store.loadCategoryDiff("2026-12-01");
    const freshLoad = store.loadCategoryDiff("2026-11-30");

    stale.resolve({} as CategorySnapshotDiffResponse);
    await staleLoad;
    expect(store.categoryDiffLoading).toBe(true);

    fresh.resolve({ fromDate: "2026-12-05" } as unknown as CategorySnapshotDiffResponse);
    await freshLoad;
    expect(store.categoryDiffLoading).toBe(false);
  });
});
