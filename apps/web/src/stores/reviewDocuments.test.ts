import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useReviewDocumentsStore } from "./reviewDocuments";
import { useAgentWorkspaceStore } from "./agentWorkspace";
import { reviewDocumentsApi } from "../api-review-documents";
import type { DataCoverageReport, ReviewSearchResult } from "@amazon-monitor/shared";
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
  it("queries coverage with the current source, date and ASIN scope and discards late scope responses", async () => {
    const store = useReviewDocumentsStore();
    store.from = "2026-10-30"; store.to = "2026-11-05";
    let finish!: (value: DataCoverageReport) => void;
    const coverage = vi.spyOn(reviewDocumentsApi, "coverage").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const result: DataCoverageReport = { checkedAt: "2026-11-05T08:00:00.000Z", scope: { orgId: 1, from: store.from, to: store.to },
      reviewReadiness: "BLOCKED", collectionScope: "organization_marketplace_run_time", groups: [], totals: [], totalGroups: 0,
      collections: [], jobs: [], dataGaps: ["No imported evidence"] };
    const pending = store.loadCoverage(25);
    expect(coverage.mock.calls[0]?.[0]).toMatchObject({ asins: ["B0SYNTH001"], reviewSourceType: "synthetic", from: "2026-10-30", to: "2026-11-05", limit: 25, offset: 25 });
    store.sourceType = "authorized_import";
    finish(result); await pending;
    expect(store.coverage).toBeNull(); expect(store.coverageLoading).toBe(false);
    coverage.mockResolvedValue(result);
    await store.loadCoverage(); expect(store.coverage).toEqual(result);
    vi.spyOn(reviewDocumentsApi, "import").mockResolvedValue({ inserted: 1, updated: 0 });
    store.authorizationReference = "grant-1"; store.importText = "[]";
    await store.importDocuments(); expect(store.coverage).toBeNull();
  });
  it("shows coverage request failures and clears the loading state", async () => {
    const store = useReviewDocumentsStore();
    vi.spyOn(reviewDocumentsApi, "coverage").mockRejectedValue(new Error("Coverage unavailable"));
    await store.loadCoverage();
    expect(store.coverageError).toBe("Coverage unavailable"); expect(store.coverageLoading).toBe(false);
  });
  it("rejects an inverted date window and an authorized import without an authorization record", async () => {
    const store = useReviewDocumentsStore();
    store.from = "2026-11-05"; store.to = "2026-10-30";
    const search = vi.spyOn(reviewDocumentsApi, "search");
    const coverage = vi.spyOn(reviewDocumentsApi, "coverage");
    await store.search();
    expect(search).not.toHaveBeenCalled(); expect(store.error).toContain("开始日期不能晚于结束日期"); expect(store.searching).toBe(false);
    await store.loadCoverage();
    expect(coverage).not.toHaveBeenCalled(); expect(store.coverageError).toContain("开始日期不能晚于结束日期"); expect(store.coverageLoading).toBe(false);
    store.sourceType = "authorized_import"; store.importText = "[]"; store.authorizationReference = "  ";
    const imported = vi.spyOn(reviewDocumentsApi, "import");
    await store.importDocuments();
    expect(imported).not.toHaveBeenCalled(); expect(store.error).toContain("授权依据"); expect(store.importing).toBe(false);
  });
});
