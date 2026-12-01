import { computed, ref } from "vue";
import type { KeywordMarketSizePoint } from "@amazon-monitor/shared";
import { keywordApi } from "../api-keywords";
import { marketSizeSparklinePoints, marketSizeTrendLabel } from "../utils/marketSizeTrend";

/**
 * Market-size trend for the selected keyword. Amazon prints the total result
 * count on every SERP ("1-16 of over 20,000 results"), and collection stores it
 * per page — this composable turns those rows into one point per day.
 */
export function useKeywordMarketSize() {
  const points = ref<KeywordMarketSizePoint[]>([]);
  const loading = ref(false);
  const error = ref("");
  let latestRequest = 0;

  async function load(keywordId: number | null, date: string, days = 30): Promise<void> {
    if (!keywordId) {
      points.value = [];
      error.value = "";
      return;
    }
    const request = ++latestRequest;
    loading.value = true;
    error.value = "";
    try {
      const response = await keywordApi.marketSize(keywordId, date, days);
      if (request !== latestRequest) return;
      points.value = response.points;
    } catch (caught) {
      if (request !== latestRequest) return;
      points.value = [];
      error.value = caught instanceof Error ? caught.message : String(caught);
    } finally {
      if (request === latestRequest) {
        loading.value = false;
      }
    }
  }

  const trendLabel = computed(() => marketSizeTrendLabel(points.value));
  const sparklinePoints = computed(() => marketSizeSparklinePoints(points.value, 64, 18));
  const latestTotal = computed(() => {
    const known = points.value.filter((point) => typeof point.total === "number");
    return known.length ? known[known.length - 1].total ?? null : null;
  });

  return { points, loading, error, load, trendLabel, sparklinePoints, latestTotal };
}
