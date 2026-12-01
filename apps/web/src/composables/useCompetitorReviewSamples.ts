import { computed, ref } from "vue";
import type { CompetitorReviewSample } from "@amazon-monitor/shared";
import { competitorApi } from "../api-competitors";
import { buildReviewThemes, compareReviewThemes, matchesReviewTheme, type ReviewTheme } from "@amazon-monitor/shared";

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
  const selectedThemeKey = ref<string | null>(null);
  const ownThemes = ref<ReviewTheme[]>([]);
  const ownReviewCount = ref(0);
  let latestRequest = 0;
  let loadedAsin: string | null = null;

  async function load(asin: string | null | undefined): Promise<void> {
    const nextAsin = asin ?? null;
    if (nextAsin !== loadedAsin) {
      // Filters belong to the previously selected competitor.
      loadedAsin = nextAsin;
      showNegativeOnly.value = false;
      selectedThemeKey.value = null;
    }
    if (!nextAsin) {
      samples.value = [];
      ownThemes.value = [];
      ownReviewCount.value = 0;
      error.value = "";
      return;
    }
    const request = ++latestRequest;
    loading.value = true;
    error.value = "";
    try {
      const response = await competitorApi.reviewSamples(nextAsin, { limit: 20 });
      if (request !== latestRequest) return;
      samples.value = response.samples;
      ownThemes.value = response.ownThemes ?? [];
      ownReviewCount.value = response.ownReviewCount ?? 0;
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
  const reviewThemes = computed(() => buildReviewThemes(samples.value));
  const themeComparison = computed(() => compareReviewThemes(ownThemes.value, reviewThemes.value));
  const visibleSamples = computed(() => {
    const byRating = showNegativeOnly.value ? samples.value.filter((sample) => sample.rating <= 2) : samples.value;
    if (!selectedThemeKey.value) return byRating;
    return byRating.filter((sample) => matchesReviewTheme(sample, selectedThemeKey.value));
  });

  function toggleTheme(themeKey: string): void {
    selectedThemeKey.value = selectedThemeKey.value === themeKey ? null : themeKey;
  }

  return {
    samples,
    visibleSamples,
    negativeCount,
    reviewThemes,
    ownThemes,
    themeComparison,
    ownReviewCount,
    showNegativeOnly,
    selectedThemeKey,
    toggleTheme,
    loading,
    error,
    load
  };
}
