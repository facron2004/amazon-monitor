import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { AiReviewVocAnalysisResponse, CollectJob, ReviewVocSummary } from "@amazon-monitor/shared";
import { aiApi } from "../api-ai";
import { reviewVocApi, type ProductReviewPayload } from "../api-review-voc";

export const REVIEW_VOC_PAGE_SIZE = 20;

export const useReviewVocStore = defineStore("reviewVoc", () => {
  const summaries = ref<ReviewVocSummary[]>([]);
  const selectedProductId = ref<number | null>(null);
  const aiAnalysis = ref<AiReviewVocAnalysisResponse | null>(null);
  const collectJob = ref<CollectJob | null>(null);
  const loading = ref(false);
  const saving = ref(false);
  const analyzing = ref(false);
  const collecting = ref(false);
  const syncLoading = ref(false);
  const error = ref<string | null>(null);
  const query = ref("");
  const page = ref(1);
  const pageSize = ref(REVIEW_VOC_PAGE_SIZE);
  const hasMore = ref(false);
  let fetchToken = 0;
  let syncToken = 0;

  const selectedSummary = computed(
    () => summaries.value.find((item) => item.productId === selectedProductId.value) ?? null
  );
  const currentPage = computed(() => page.value);

  async function fetchSummaries(date: string, nextPage = page.value): Promise<void> {
    const token = ++fetchToken;
    const requestedPage = Math.max(1, nextPage);
    if (aiAnalysis.value?.date !== date) aiAnalysis.value = null;
    loading.value = true;
    error.value = null;
    try {
      const rows = await reviewVocApi.listSummaries({
        date,
        q: query.value,
        limit: pageSize.value + 1,
        offset: (requestedPage - 1) * pageSize.value
      });
      if (token !== fetchToken) return;
      hasMore.value = rows.length > pageSize.value;
      summaries.value = rows.slice(0, pageSize.value);
      page.value = requestedPage;
      const stillVisible = summaries.value.some((item) => item.productId === selectedProductId.value);
      if (!stillVisible) {
        selectedProductId.value = summaries.value[0]?.productId ?? null;
        aiAnalysis.value = null;
      }
      if (selectedProductId.value === null) {
        collectJob.value = null;
      } else {
        await loadCollectJob(selectedProductId.value, token);
      }
    } catch (err) {
      if (token !== fetchToken) return;
      error.value = (err as Error).message;
      summaries.value = [];
      hasMore.value = false;
      selectedProductId.value = null;
      collectJob.value = null;
    } finally {
      if (token === fetchToken) loading.value = false;
    }
  }

  async function search(date: string): Promise<void> {
    page.value = 1;
    await fetchSummaries(date, 1);
  }

  async function goToPage(date: string, nextPage: number): Promise<void> {
    if (nextPage < 1 || loading.value) return;
    if (nextPage > page.value && !hasMore.value) return;
    await fetchSummaries(date, nextPage);
  }

  async function loadCollectJob(productId: number, token = fetchToken): Promise<void> {
    const requestToken = ++syncToken;
    syncLoading.value = true;
    try {
      const jobs = await reviewVocApi.listJobs();
      if (token !== fetchToken || requestToken !== syncToken || selectedProductId.value !== productId) return;
      collectJob.value = jobs.find((job) => job.taskType === "review_voc" && job.targetId === productId) ?? null;
    } catch (err) {
      if (token !== fetchToken || requestToken !== syncToken || selectedProductId.value !== productId) return;
      collectJob.value = null;
      error.value = `采集状态读取失败：${(err as Error).message}`;
    } finally {
      if (requestToken === syncToken) syncLoading.value = false;
    }
  }

  async function saveReview(productId: number, payload: ProductReviewPayload, date: string): Promise<void> {
    saving.value = true;
    error.value = null;
    try {
      await reviewVocApi.upsertReview(productId, payload);
      selectedProductId.value = productId;
      aiAnalysis.value = null;
      await fetchSummaries(date, page.value);
    } catch (err) {
      error.value = (err as Error).message;
      throw err;
    } finally {
      saving.value = false;
    }
  }

  async function analyzeSelected(date: string): Promise<void> {
    if (selectedProductId.value === null || analyzing.value) return;
    const productId = selectedProductId.value;
    analyzing.value = true;
    error.value = null;
    try {
      const analysis = await aiApi.analyzeReviewVoc(productId, date);
      if (selectedProductId.value !== productId) return;
      aiAnalysis.value = analysis;
    } catch (err) {
      if (selectedProductId.value === productId) error.value = (err as Error).message;
      throw err;
    } finally {
      analyzing.value = false;
    }
  }

  async function collectSelected(date: string, forceRefresh = false): Promise<void> {
    if (selectedProductId.value === null || collecting.value) return;
    const productId = selectedProductId.value;
    collecting.value = true;
    error.value = null;
    try {
      const queued = await reviewVocApi.collect({ targetId: productId, date, forceRefresh });
      if (selectedProductId.value === productId) {
        collectJob.value = queued.find((job) => job.targetId === productId) ?? collectJob.value;
      }
    } catch (err) {
      if (selectedProductId.value === productId) error.value = (err as Error).message;
      throw err;
    } finally {
      collecting.value = false;
    }
  }

  function selectProduct(productId: number): void {
    if (selectedProductId.value === productId) return;
    selectedProductId.value = productId;
    aiAnalysis.value = null;
    collectJob.value = null;
    void loadCollectJob(productId);
  }

  return {
    summaries,
    selectedProductId,
    selectedSummary,
    aiAnalysis,
    collectJob,
    loading,
    saving,
    analyzing,
    collecting,
    syncLoading,
    error,
    query,
    page,
    pageSize,
    hasMore,
    currentPage,
    fetchSummaries,
    search,
    goToPage,
    loadCollectJob,
    saveReview,
    analyzeSelected,
    collectSelected,
    selectProduct
  };
});
