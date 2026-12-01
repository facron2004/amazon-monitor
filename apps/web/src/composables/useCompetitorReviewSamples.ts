import { computed, ref } from "vue";
import type { CompetitorReviewSample } from "@amazon-monitor/shared";
import { competitorApi } from "../api-competitors";

/**
 * Collected review samples for one competitor ASIN.
 *
 * These come from the competitor VOC collection (`collect:competitor-voc`): they
 * are the buyer complaints about the competitor, loaded lazily when a drawer opens.
 */
export function useCompetitorReviewSamples() {
  const samples = ref<CompetitorReviewSample[]>([]);
  const loading = ref(false);
  const error = ref("");
  const showNegativeOnly = ref(false);
  let latestRequest = 0;

  async function load(asin: string | null | undefined): Promise<void> {
    if (!asin) {
      samples.value = [];
      error.value = "";
      showNegativeOnly.value = false;
      return;
    }
    const request = ++latestRequest;
    loading.value = true;
    error.value = "";
    try {
      const response = await competitorApi.reviewSamples(asin, { limit: 20 });
      if (request !== latestRequest) return;
      samples.value = response.samples;
    } catch (caught) {
      if (request !== latestRequest) return;
      samples.value = [];
      error.value = caught instanceof Error ? caught.message : String(caught);
    } finally {
      if (request === latestRequest) {
        loading.value = false;
      }
    }
  }

  const negativeCount = computed(() => samples.value.filter((sample) => sample.rating <= 2).length);
  const visibleSamples = computed(() =>
    showNegativeOnly.value ? samples.value.filter((sample) => sample.rating <= 2) : samples.value
  );

  return { samples, visibleSamples, negativeCount, showNegativeOnly, loading, error, load };
}
