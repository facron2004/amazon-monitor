import { computed, ref, watch, type ComputedRef, type Ref } from "vue";
import type { ProductPriceHistory } from "@amazon-monitor/shared";
import { categoryApi } from "../api-categories";
import {
  DEFAULT_PRICE_HISTORY_WINDOW,
  filterPriceHistoryWindow,
  type PriceHistoryWindowKey
} from "../utils/actionCenterPriceTimeline";

/**
 * The endpoint caps `limit` at 1000. One ASIN collects at most one row per
 * collection day, so a single page already carries its whole history and the
 * time-span switch can filter locally instead of paying a request per window.
 */
export const PRICE_HISTORY_FETCH_LIMIT = 1000;

export interface ProductPriceHistoryWindowSource {
  asin: () => string | null | undefined;
  categoryId: () => number | null | undefined;
  /** Rows the parent already holds; used until the windowed history arrives. */
  fallbackRows: () => ProductPriceHistory[];
}

export interface ProductPriceHistoryWindowState {
  windowKey: Ref<PriceHistoryWindowKey>;
  rows: ComputedRef<ProductPriceHistory[]>;
  loading: Ref<boolean>;
  error: Ref<string>;
  hasAnyHistory: ComputedRef<boolean>;
  reload: () => Promise<void>;
}

export function useProductPriceHistoryWindow(source: ProductPriceHistoryWindowSource): ProductPriceHistoryWindowState {
  const windowKey = ref<PriceHistoryWindowKey>(DEFAULT_PRICE_HISTORY_WINDOW);
  const fetchedRows = ref<ProductPriceHistory[]>([]);
  const loading = ref(false);
  const error = ref("");
  let latestRequestId = 0;

  const sourceRows = computed(() => (fetchedRows.value.length > 0 ? fetchedRows.value : source.fallbackRows()));
  const rows = computed(() => filterPriceHistoryWindow(sourceRows.value, windowKey.value));
  const hasAnyHistory = computed(() => sourceRows.value.length > 0);

  async function reload(): Promise<void> {
    latestRequestId += 1;
    const requestId = latestRequestId;
    error.value = "";
    const asin = source.asin()?.trim() ?? "";
    // Drop the previous ASIN's history before awaiting: the drawer is reused when
    // the operator clicks another row, and stale rows would label the new product.
    fetchedRows.value = [];
    if (!asin) {
      loading.value = false;
      return;
    }

    loading.value = true;
    try {
      const history = await categoryApi.productPriceHistory({
        asin,
        categoryId: source.categoryId() ?? undefined,
        limit: PRICE_HISTORY_FETCH_LIMIT
      });
      // A newer ASIN superseded this request: keep its rows and drop this payload.
      if (requestId !== latestRequestId) return;
      fetchedRows.value = history;
    } catch (caught) {
      if (requestId !== latestRequestId) return;
      fetchedRows.value = [];
      error.value = caught instanceof Error ? caught.message : String(caught);
    } finally {
      if (requestId === latestRequestId) {
        loading.value = false;
      }
    }
  }

  watch(
    [() => source.asin(), () => source.categoryId()],
    () => {
      void reload();
    },
    { immediate: true }
  );

  return { windowKey, rows, loading, error, hasAnyHistory, reload };
}
