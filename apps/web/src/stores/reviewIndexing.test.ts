import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { ReviewEmbeddingIndexStatus } from "@amazon-monitor/shared";
import { reviewIndexingApi } from "../api-review-indexing";
import { useReviewIndexingStore } from "./reviewIndexing";
import { useReviewDocumentsStore } from "./reviewDocuments";
import { useSessionStore } from "./session";

const profile = { providerId: "synthetic", model: "synthetic-test", dimension: 3, schemaVersion: "review-chunks-v1" };
const status: ReviewEmbeddingIndexStatus = { available: true, unavailableReason: null, profile, sourceType: "synthetic",
  totals: { missing: 0, stale: 0, processing: 0, indexed: 1, failed: 0, blocked: 0 }, totalDocuments: 1,
  documents: [], recentCalls: [], recentCallsScope: "organization_source_profile", limit: 25, offset: 0 };
beforeEach(() => { vi.restoreAllMocks(); vi.useFakeTimers(); setActivePinia(createPinia()); });
afterEach(() => { useReviewIndexingStore().$dispose(); vi.useRealTimers(); });

describe("semantic index panel state", () => {
  it("passes the visible scope and preserves unavailable coverage as unknown", async () => {
    const docs = useReviewDocumentsStore(); docs.from = "2026-10-01"; docs.to = "2026-11-01";
    const store = useReviewIndexingStore();
    const load = vi.spyOn(reviewIndexingApi, "status").mockResolvedValue({ ...status, available: false, unavailableReason: "disabled", profile: null, totals: null, totalDocuments: null });
    await store.loadStatus(25);
    expect(load.mock.calls[0]?.[0]).toEqual({ marketplace: "amazon.com", asins: ["B0SYNTH001"], sourceType: "synthetic", from: "2026-10-01", to: "2026-11-01", limit: 25, offset: 25 });
    expect(store.status?.totalDocuments).toBeNull(); expect(store.status?.totals).toBeNull();
  });
  it("discards responses and clears evidence when scope or authenticated organization changes", async () => {
    const store = useReviewIndexingStore(); let finish!: (value: ReviewEmbeddingIndexStatus) => void;
    vi.spyOn(reviewIndexingApi, "status").mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValue(status);
    const pending = store.loadStatus(); useReviewDocumentsStore().sourceType = "authorized_import";
    finish(status); await pending; expect(store.status).toBeNull();
    await store.loadStatus(); expect(store.status).not.toBeNull();
    useSessionStore().organization = { id: 2, name: "Other", plan: "standard", status: "active", createdAt: "2026-11-05", updatedAt: "2026-11-05" };
    expect(store.status).toBeNull(); expect(store.message).toBeNull();
  });
  it("polls only processing indices while open and stops on close or disposal", async () => {
    const store = useReviewIndexingStore();
    const load = vi.spyOn(reviewIndexingApi, "status").mockResolvedValue({ ...status, totals: { ...status.totals!, processing: 1 } });
    store.setOpen(true); await vi.advanceTimersByTimeAsync(1001); expect(load).toHaveBeenCalledTimes(2);
    store.setOpen(false); await vi.advanceTimersByTimeAsync(3000); expect(load).toHaveBeenCalledTimes(2);
    store.setOpen(true); await vi.advanceTimersByTimeAsync(1); store.$dispose();
    await vi.advanceTimersByTimeAsync(3000); expect(load).toHaveBeenCalledTimes(3);
  });
  it("cancels a pending poll before submission and reports acceptance separately from completion", async () => {
    const store = useReviewIndexingStore();
    const load = vi.spyOn(reviewIndexingApi, "status").mockResolvedValue({ ...status, totals: { ...status.totals!, processing: 1 } });
    let finish!: (value: Awaited<ReturnType<typeof reviewIndexingApi.start>>) => void;
    vi.spyOn(reviewIndexingApi, "start").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    store.setOpen(true); await vi.advanceTimersByTimeAsync(1);
    const pending = store.startIndexing(); await vi.advanceTimersByTimeAsync(2000);
    expect(load).toHaveBeenCalledTimes(1);
    finish({ accepted: true, sourceType: "synthetic", profile, documentCount: 1 }); await pending;
    expect(store.message).toContain("已受理本页 1 条"); expect(store.indexing).toBe(false); expect(load).toHaveBeenCalledTimes(2);
    store.setOpen(false);
  });
  it("surfaces submission failures and drops acceptance from an old scope", async () => {
    const store = useReviewIndexingStore();
    vi.spyOn(reviewIndexingApi, "start").mockRejectedValueOnce(new Error("Service unavailable"));
    await store.startIndexing(); expect(store.error).toBe("Service unavailable"); expect(store.indexing).toBe(false);
    let finish!: (value: Awaited<ReturnType<typeof reviewIndexingApi.start>>) => void;
    vi.mocked(reviewIndexingApi.start).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = store.startIndexing(); useReviewDocumentsStore().asin = "B000TEST02";
    finish({ accepted: true, sourceType: "synthetic", profile, documentCount: 1 }); await pending;
    expect(store.message).toBeNull(); expect(store.status).toBeNull();
  });
  it("retries one failed document only when that review date is unique on the page", async () => {
    const store = useReviewIndexingStore();
    const failed = { documentId: 9, documentContentHash: "b".repeat(64), marketplace: "amazon.com", asin: "B0SYNTH001",
      documentType: "review" as const, reviewedAt: "2026-11-01", sourceType: "synthetic" as const, state: "failed" as const,
      chunkCount: 0, errorCode: "embedding_unavailable", updatedAt: null };
    store.status = { ...status, documents: [failed] };
    const start = vi.spyOn(reviewIndexingApi, "start").mockResolvedValue({ accepted: true, sourceType: "synthetic", profile, documentCount: 1 });
    vi.spyOn(reviewIndexingApi, "status").mockResolvedValue(status);
    await store.startIndexing(9);
    expect(start.mock.calls[0]?.[0]).toEqual({ marketplace: "amazon.com", asins: ["B0SYNTH001"], sourceType: "synthetic", from: "2026-11-01", to: "2026-11-01", limit: 1, offset: 0 });
    expect(store.message).toContain("已重试原文 #9"); expect(store.indexing).toBe(false);
    store.status = { ...status, documents: [failed, { ...failed, documentId: 10, reviewedAt: "2026-11-01" }] };
    await store.startIndexing(9);
    expect(start).toHaveBeenCalledTimes(1); expect(store.error).toContain("同一天还有其他原文");
    await store.startIndexing(99);
    expect(start).toHaveBeenCalledTimes(1); expect(store.error).toContain("只能重试");
  });
});
