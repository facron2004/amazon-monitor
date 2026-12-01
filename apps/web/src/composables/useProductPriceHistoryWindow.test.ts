import { effectScope, nextTick, ref, type EffectScope } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProductPriceHistory } from "@amazon-monitor/shared";
import { categoryApi } from "../api-categories";
import { PRICE_HISTORY_FETCH_LIMIT, useProductPriceHistoryWindow } from "./useProductPriceHistoryWindow.js";

describe("useProductPriceHistoryWindow", () => {
  let scope: EffectScope | null = null;

  afterEach(() => {
    scope?.stop();
    scope = null;
    vi.restoreAllMocks();
  });

  function mount(
    asin: ReturnType<typeof ref<string | null>>,
    categoryId: number | null,
    fallbackRows: ProductPriceHistory[] = []
  ) {
    scope = effectScope();
    const state = scope.run(() =>
      useProductPriceHistoryWindow({
        asin: () => asin.value,
        categoryId: () => categoryId,
        fallbackRows: () => fallbackRows
      })
    );
    if (!state) throw new Error("composable did not run");
    return state;
  }

  it("loads the whole ASIN history once and switches spans locally", async () => {
    const fetchSpy = vi.spyOn(categoryApi, "productPriceHistory").mockResolvedValue([
      priceRow("2026-05-01", 219),
      priceRow("2026-05-25", 209),
      priceRow("2026-06-19", 199),
      priceRow("2026-06-20", 179)
    ]);
    const asin = ref<string | null>("B0PRICE001");
    const state = mount(asin, 1);
    await settle();

    expect(fetchSpy).toHaveBeenCalledWith({
      asin: "B0PRICE001",
      categoryId: 1,
      limit: PRICE_HISTORY_FETCH_LIMIT
    });
    expect(dates(state.rows.value)).toEqual(["2026-05-25", "2026-06-19", "2026-06-20"]);

    state.windowKey.value = "7d";
    expect(dates(state.rows.value)).toEqual(["2026-06-19", "2026-06-20"]);

    state.windowKey.value = "all";
    expect(dates(state.rows.value)).toEqual(["2026-05-01", "2026-05-25", "2026-06-19", "2026-06-20"]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(state.loading.value).toBe(false);
  });

  it("drops a stale response when the ASIN changes mid-flight", async () => {
    const stale = deferred<ProductPriceHistory[]>();
    const fresh = deferred<ProductPriceHistory[]>();
    vi.spyOn(categoryApi, "productPriceHistory")
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise);
    const asin = ref<string | null>("B0OLD0001");
    const state = mount(asin, 1);
    asin.value = "B0NEW0002";
    await settle();

    fresh.resolve([priceRow("2026-06-20", 179)]);
    await settle();
    stale.resolve([priceRow("2026-01-02", 999)]);
    await settle();

    expect(dates(state.rows.value)).toEqual(["2026-06-20"]);
    expect(state.loading.value).toBe(false);
  });

  it("drops the previous ASIN rows while the next history loads", async () => {
    const first = deferred<ProductPriceHistory[]>();
    const second = deferred<ProductPriceHistory[]>();
    vi.spyOn(categoryApi, "productPriceHistory")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const asin = ref<string | null>("B0OLD0001");
    const state = mount(asin, 1);
    first.resolve([priceRow("2026-06-01", 900)]);
    await settle();
    expect(dates(state.rows.value)).toEqual(["2026-06-01"]);

    asin.value = "B0NEW0002";
    await settle();
    expect(state.loading.value).toBe(true);
    expect(state.rows.value).toEqual([]);

    second.resolve([priceRow("2026-06-20", 179)]);
    await settle();
    expect(dates(state.rows.value)).toEqual(["2026-06-20"]);
    expect(state.loading.value).toBe(false);
  });

  it("falls back to the parent rows and surfaces the failure", async () => {
    vi.spyOn(categoryApi, "productPriceHistory").mockRejectedValue(new Error("history unavailable"));
    const state = mount(ref<string | null>("B0PRICE001"), 1, [priceRow("2026-06-20", 179)]);
    await settle();

    expect(state.error.value).toBe("history unavailable");
    expect(dates(state.rows.value)).toEqual(["2026-06-20"]);
    expect(state.hasAnyHistory.value).toBe(true);
  });

  it("skips the request when no ASIN is selected", async () => {
    const fetchSpy = vi.spyOn(categoryApi, "productPriceHistory");
    const state = mount(ref<string | null>(null), 1);
    await settle();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(state.loading.value).toBe(false);
    expect(state.hasAnyHistory.value).toBe(false);
    expect(state.rows.value).toEqual([]);
  });
});

async function settle(): Promise<void> {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function dates(rows: ProductPriceHistory[]): string[] {
  return rows.map((row) => row.snapshotDate);
}

function priceRow(snapshotDate: string, currentPrice: number): ProductPriceHistory {
  return {
    snapshotDate,
    categoryId: 1,
    categoryName: "Ice Makers",
    marketplace: "amazon.com",
    asin: "B0PRICE001",
    brand: "Acme",
    title: "Acme Ice Maker",
    currentPrice,
    reviewCount: 100,
    previousReviewCount: null,
    reviewCountChange: null,
    iceType: null,
    couponText: null,
    couponValue: null,
    couponRate: null,
    dealBadge: null,
    finalEstimatedPrice: null,
    t30LowPrice: null,
    t60LowPrice: null,
    t90LowPrice: null,
    monitoringLowPrice: null
  };
}
