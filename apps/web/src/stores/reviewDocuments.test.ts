import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useReviewDocumentsStore } from "./reviewDocuments";
import { useAgentWorkspaceStore } from "./agentWorkspace";
import { reviewDocumentsApi } from "../api-review-documents";
import type { ReviewSearchResult } from "@amazon-monitor/shared";
beforeEach(() => { vi.restoreAllMocks(); setActivePinia(createPinia()); });
describe("Review evidence workbench", () => {
  it("imports explicit synthetic samples and carries the successful query/vector/scope into Agent research", async () => {
    const store = useReviewDocumentsStore(); store.loadSample();
    const imported = vi.spyOn(reviewDocumentsApi, "import").mockResolvedValue({ inserted: 3, updated: 0 });
    await store.importDocuments();
    expect(imported.mock.calls[0]?.[0]).toMatchObject({ sourceType: "synthetic", sourceReference: "synthetic-demo-v1", format: "json" });
    const result: ReviewSearchResult = { hits: [{ score: 1, keywordRank: 1, semanticRank: 1, document: {
      id: 1, orgId: 1, marketplace: "amazon.com", asin: "B0SYNTH001", documentType: "review", externalId: "test-1", rating: 1,
      reviewedAt: "2026-11-04", title: "Leaking lid", content: "The lid leaks.", sourceType: "synthetic", sourceReference: "synthetic-unit-test",
      authorizationReference: null, importedAt: "2026-11-04T00:00:00.000Z", contentHash: "test-hash", embedding: null,
    } }], mode: "hybrid", warnings: [], candidateTruncated: false };
    vi.spyOn(reviewDocumentsApi, "search").mockResolvedValue(result);
    await store.search();
    const run = vi.spyOn(useAgentWorkspaceStore(), "startRun").mockResolvedValue();
    await store.research();
    expect(run.mock.calls[0]?.[0].freshness).toMatchObject({ datasets: ["review_text"], asin: "B0SYNTH001", reviewSourceType: "synthetic",
      reviewQueryEmbedding: { query: "leaking lid", model: "synthetic-demo-3", vector: [1, 0, 0] } });
    store.sourceType = "authorized_import";
    await store.research(); expect(run).toHaveBeenCalledTimes(1);
  });
  it("ignores a search response when the source or ASIN changes", async () => {
    const store = useReviewDocumentsStore();
    let finish!: (value: ReviewSearchResult) => void;
    vi.spyOn(reviewDocumentsApi, "search").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const search = store.search(); store.asin = "B0SYNTH002";
    finish({ hits: [], mode: "keyword", warnings: [], candidateTruncated: false }); await search;
    expect(store.result).toBeNull(); expect(store.searching).toBe(false);
  });
});
