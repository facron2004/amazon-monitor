import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { AiReviewVocAnalysisResponse, CollectJob, ReviewVocSummary } from "@amazon-monitor/shared";
import { aiApi } from "../api-ai";
import { reviewVocApi } from "../api-review-voc";
import { REVIEW_VOC_PAGE_SIZE, useReviewVocStore } from "./reviewVoc";

function summary(productId: number): ReviewVocSummary {
  return {
    productId,
    orgId: 1,
    sku: `SKU-${productId}`,
    asin: `B00${productId}`,
    marketplace: "amazon.com",
    brand: "Acme",
    productTitle: `Product ${productId}`,
    date: "2026-11-19",
    windowDays: 30,
    reviewCount: 1,
    negativeCount: 0,
    neutralCount: 0,
    positiveCount: 1,
    averageRating: 5,
    negativeRate: 0,
    level: "healthy",
    topTopics: [],
    issues: [],
    recentReviews: [],
    freshness: {
      dataSource: "manual",
      lastSyncedAt: "2026-11-19T00:00:00.000Z",
      syncStatus: "manual",
      syncError: null
    }
  };
}

function job(targetId: number, status: CollectJob["status"] = "pending"): CollectJob {
  return {
    id: targetId,
    orgId: 1,
    taskType: "review_voc",
    targetId,
    date: "2026-11-19",
    forceRefresh: false,
    status,
    createdAt: "2026-11-19T00:00:00.000Z",
    startedAt: null,
    completedAt: status === "completed" ? "2026-11-19T01:00:00.000Z" : null,
    errorMessage: status === "failed" ? "blocked" : null,
    retryCount: 0,
    nextAttemptAt: status === "failed" ? "2026-11-19T02:00:00.000Z" : null
  };
}

describe("useReviewVocStore", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
  });

  it("pages summaries and keeps one extra row only as a has-more signal", async () => {
    const rows = Array.from({ length: REVIEW_VOC_PAGE_SIZE + 1 }, (_value, index) => summary(index + 1));
    const listSummaries = vi.spyOn(reviewVocApi, "listSummaries").mockResolvedValue(rows);
    vi.spyOn(reviewVocApi, "listJobs").mockResolvedValue([]);
    const store = useReviewVocStore();

    await store.fetchSummaries("2026-11-19", 1);

    expect(listSummaries).toHaveBeenCalledWith({
      date: "2026-11-19",
      q: "",
      limit: REVIEW_VOC_PAGE_SIZE + 1,
      offset: 0
    });
    expect(store.summaries).toHaveLength(REVIEW_VOC_PAGE_SIZE);
    expect(store.hasMore).toBe(true);
    expect(store.selectedProductId).toBe(1);
  });

  it("does not advance past the last page and resets search to page 1", async () => {
    const listSummaries = vi.spyOn(reviewVocApi, "listSummaries").mockResolvedValue([summary(1)]);
    vi.spyOn(reviewVocApi, "listJobs").mockResolvedValue([]);
    const store = useReviewVocStore();
    await store.fetchSummaries("2026-11-19", 1);

    await store.goToPage("2026-11-19", 2);
    store.query = "lid";
    await store.search("2026-11-19");

    expect(listSummaries).toHaveBeenLastCalledWith({
      date: "2026-11-19",
      q: "lid",
      limit: REVIEW_VOC_PAGE_SIZE + 1,
      offset: 0
    });
    expect(listSummaries).toHaveBeenCalledTimes(2);
    expect(store.currentPage).toBe(1);
  });

  it("queues a review_voc collection for the selected SKU and ignores a second click", async () => {
    vi.spyOn(reviewVocApi, "listSummaries").mockResolvedValue([summary(7)]);
    vi.spyOn(reviewVocApi, "listJobs").mockResolvedValue([]);
    let finish!: (value: CollectJob[]) => void;
    const collect = vi.spyOn(reviewVocApi, "collect").mockImplementation(
      () => new Promise((resolve) => { finish = resolve; })
    );
    const store = useReviewVocStore();
    await store.fetchSummaries("2026-11-19");

    const first = store.collectSelected("2026-11-19", true);
    const second = store.collectSelected("2026-11-19", true);
    finish([job(7)]);
    await Promise.all([first, second]);

    expect(collect).toHaveBeenCalledTimes(1);
    expect(collect).toHaveBeenCalledWith({ targetId: 7, date: "2026-11-19", forceRefresh: true });
    expect(store.collectJob?.targetId).toBe(7);
    expect(store.collecting).toBe(false);
  });

  it("runs only one analysis until the first request settles", async () => {
    vi.spyOn(reviewVocApi, "listSummaries").mockResolvedValue([summary(4)]);
    vi.spyOn(reviewVocApi, "listJobs").mockResolvedValue([]);
    let finish!: (value: AiReviewVocAnalysisResponse) => void;
    const analyze = vi.spyOn(aiApi, "analyzeReviewVoc").mockImplementation(
      () => new Promise((resolve) => { finish = resolve; })
    );
    const store = useReviewVocStore();
    await store.fetchSummaries("2026-11-19");

    const first = store.analyzeSelected("2026-11-19");
    const second = store.analyzeSelected("2026-11-19");
    finish({ date: "2026-11-19" } as AiReviewVocAnalysisResponse);
    await Promise.all([first, second]);

    expect(analyze).toHaveBeenCalledTimes(1);
    expect(analyze).toHaveBeenCalledWith(4, "2026-11-19");
    expect(store.analyzing).toBe(false);
  });

  it("keeps a failed load separate from an empty result", async () => {
    vi.spyOn(reviewVocApi, "listSummaries").mockRejectedValue(new Error("VOC 不可用"));
    const store = useReviewVocStore();

    await store.fetchSummaries("2026-11-19");

    expect(store.error).toBe("VOC 不可用");
    expect(store.summaries).toEqual([]);
    expect(store.loading).toBe(false);
    expect(store.selectedSummary).toBeNull();
  });

  it("shows the latest failed review job, including its cooldown", async () => {
    vi.spyOn(reviewVocApi, "listSummaries").mockResolvedValue([summary(9)]);
    vi.spyOn(reviewVocApi, "listJobs").mockResolvedValue([
      job(3, "completed"),
      job(9, "failed")
    ]);
    const store = useReviewVocStore();

    await store.fetchSummaries("2026-11-19");

    expect(store.collectJob).toMatchObject({ targetId: 9, status: "failed", errorMessage: "blocked" });
  });

  it("names a sync-state read failure instead of looking like an empty queue", async () => {
    vi.spyOn(reviewVocApi, "listSummaries").mockResolvedValue([summary(9)]);
    vi.spyOn(reviewVocApi, "listJobs").mockRejectedValue(new Error("队列不可用"));
    const store = useReviewVocStore();

    await store.fetchSummaries("2026-11-19");

    expect(store.collectJob).toBeNull();
    expect(store.error).toBe("采集状态读取失败：队列不可用");
  });
});
