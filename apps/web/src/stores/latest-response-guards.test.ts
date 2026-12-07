import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { OwnedProductListItem, ProductProfitPlan } from "@amazon-monitor/shared";
import { profitApi, type ProfitSettingResponse } from "../api-profit";
import { productApi } from "../api-products";
import { useProfitStore } from "./profit";
import { useProductStore } from "./products";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Both tabs render a list for the globally selected date and refetch on every
 * date/filter change. Two overlapping requests used to let the *older* response
 * win, so the table showed another date's rows under the current date, and its
 * `finally` cleared `loading` while the newer request was still running.
 */
describe("date switch race guards", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
  });

  it("keeps the newest products response when an older one arrives later", async () => {
    const older = deferred<OwnedProductListItem[]>();
    const newer = deferred<OwnedProductListItem[]>();
    const list = vi
      .spyOn(productApi, "listProducts")
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise);
    const store = useProductStore();
    const newerRows = [{ id: 2 } as OwnedProductListItem];
    const olderRows = [{ id: 1 } as OwnedProductListItem];

    const firstLoad = store.fetchProducts("2026-12-01");
    const secondLoad = store.fetchProducts("2026-12-02");

    newer.resolve(newerRows);
    await secondLoad;
    expect(store.products).toEqual(newerRows);

    older.resolve(olderRows);
    await firstLoad;
    expect(store.products).toEqual(newerRows);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("keeps the spinner up while the newer products request is still in flight", async () => {
    const older = deferred<OwnedProductListItem[]>();
    const newer = deferred<OwnedProductListItem[]>();
    vi.spyOn(productApi, "listProducts")
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise);
    const store = useProductStore();

    const firstLoad = store.fetchProducts("2026-12-01");
    const secondLoad = store.fetchProducts("2026-12-02");

    older.resolve([{ id: 1 } as OwnedProductListItem]);
    await firstLoad;
    // The stale request's `finally` must not clear the newer request's loading.
    expect(store.loading).toBe(true);

    newer.resolve([{ id: 2 } as OwnedProductListItem]);
    await secondLoad;
    expect(store.loading).toBe(false);
    expect(store.products).toEqual([{ id: 2 }]);
  });

  it("drops a stale profit plan response and its error", async () => {
    const older = deferred<ProductProfitPlan[]>();
    const newer = deferred<ProductProfitPlan[]>();
    vi.spyOn(profitApi, "listPlans")
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise);
    const store = useProfitStore();
    const newerRows = [{ productId: 2 } as ProductProfitPlan];

    const firstLoad = store.fetchPlans("2026-12-01");
    const secondLoad = store.fetchPlans("2026-12-02");

    newer.resolve(newerRows);
    await secondLoad;
    expect(store.plans).toEqual(newerRows);

    older.resolve([{ productId: 1 } as ProductProfitPlan]);
    await firstLoad;
    expect(store.plans).toEqual(newerRows);
    expect(store.loading).toBe(false);
  });

  it("keeps the newest profit response visible after a save-triggered refetch", async () => {
    const background = deferred<ProductProfitPlan[]>();
    const afterSave = deferred<ProductProfitPlan[]>();
    vi.spyOn(profitApi, "listPlans")
      .mockImplementationOnce(() => background.promise)
      .mockImplementationOnce(() => afterSave.promise);
    vi.spyOn(profitApi, "upsertSetting").mockResolvedValue({} as ProfitSettingResponse);
    const store = useProfitStore();
    const savedRows = [{ productId: 7 } as ProductProfitPlan];

    // A background refresh is already in flight when the operator saves.
    const refresh = store.fetchPlans("2026-12-02");
    const save = store.saveSetting(7, {}, "2026-12-02");

    afterSave.resolve(savedRows);
    await save;
    expect(store.plans).toEqual(savedRows);

    background.resolve([{ productId: 7, purchaseCost: 1 } as unknown as ProductProfitPlan]);
    await refresh;
    expect(store.plans).toEqual(savedRows);
  });
});
