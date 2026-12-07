import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { categoryApi } from "../api-categories";
import { loadCategoryDetailBundle, resolveCategoryDataDate } from "./category-data";
import { useCategoryStore } from "./category";

vi.mock("./category-data", () => ({
  resolveCategoryDataDate: vi.fn(),
  loadCategoryDetailBundle: vi.fn()
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function bundle(date: string) {
  return {
    categoryDetail: { snapshotDate: date } as never,
    categorySignals: [],
    bsrQuality: [],
    bsrRankChanges: [],
    actionInsights: [],
    activityEvents: [],
    priceHistory: []
  };
}

/** Flush pending microtasks (the store awaits a mocked async resolver first). */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Every date change on the categories tab starts a 2 + 7 request chain. The
 * slowest chain used to win, so the board rendered the previous date while the
 * date picker already showed the new one, and `categoryDataDate` (which the
 * report panel reads) pointed at the stale day.
 */
describe("category load race", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    vi.mocked(resolveCategoryDataDate).mockReset();
    vi.mocked(loadCategoryDetailBundle).mockReset();
    vi.mocked(resolveCategoryDataDate).mockImplementation(async (_id, date) => date);
  });

  it("stops a superseded detail load before it fires its bundle requests", async () => {
    const olderResolver = deferred<string>();
    vi.mocked(resolveCategoryDataDate)
      .mockImplementationOnce(() => olderResolver.promise)
      .mockImplementation(async (_id, date) => date);
    vi.mocked(loadCategoryDetailBundle).mockResolvedValue(bundle("2026-12-02") as never);
    const store = useCategoryStore();
    store.selectedCategoryId = 7;

    const olderLoad = store.loadCategoryDetail("2026-12-01");
    const newerLoad = store.loadCategoryDetail("2026-12-02");
    await newerLoad;
    expect(store.categoryDataDate).toBe("2026-12-02");

    olderResolver.resolve("2026-12-01");
    await olderLoad;
    expect(store.categoryDataDate).toBe("2026-12-02");
    // The stale chain never asked for the 7-request bundle at all.
    expect(loadCategoryDetailBundle).toHaveBeenCalledTimes(1);
  });

  it("does not let an in-flight bundle overwrite the newer date's board", async () => {
    const olderBundle = deferred<ReturnType<typeof bundle>>();
    const newerBundle = deferred<ReturnType<typeof bundle>>();
    vi.mocked(loadCategoryDetailBundle)
      .mockImplementationOnce(() => olderBundle.promise as never)
      .mockImplementationOnce(() => newerBundle.promise as never);
    const store = useCategoryStore();
    store.selectedCategoryId = 7;

    const olderLoad = store.loadCategoryDetail("2026-12-01");
    await flush(); // older load is now awaiting its bundle
    const newerLoad = store.loadCategoryDetail("2026-12-02");

    newerBundle.resolve(bundle("2026-12-02"));
    await newerLoad;
    expect(store.categoryDataDate).toBe("2026-12-02");
    expect(store.categoryDetail).toMatchObject({ snapshotDate: "2026-12-02" });

    olderBundle.resolve(bundle("2026-12-01"));
    await olderLoad;
    expect(store.categoryDataDate).toBe("2026-12-02");
    expect(store.categoryDetail).toMatchObject({ snapshotDate: "2026-12-02" });
  });

  it("drops the stale category list so the newest snapshot wins", async () => {
    const olderList = deferred<never>();
    const newerList = deferred<never>();
    vi.spyOn(categoryApi, "categories")
      .mockImplementationOnce(() => olderList.promise as never)
      .mockImplementationOnce(() => newerList.promise as never);
    vi.mocked(loadCategoryDetailBundle).mockResolvedValue(bundle("2026-12-02") as never);
    const store = useCategoryStore();

    const olderLoad = store.loadCategories("2026-12-01");
    const newerLoad = store.loadCategories("2026-12-02");

    newerList.resolve([{ id: 2, name: "Newest" }] as never);
    await newerLoad;
    expect(store.categories).toEqual([{ id: 2, name: "Newest" }]);

    olderList.resolve([{ id: 1, name: "Stale" }] as never);
    await olderLoad;
    expect(store.categories).toEqual([{ id: 2, name: "Newest" }]);
  });
});
