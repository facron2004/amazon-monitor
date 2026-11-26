import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { ReviewInsightResult, ReviewIssueAnnotation, ReviewIssueAnnotationSummary } from "@amazon-monitor/shared";
import { useReviewDocumentsStore } from "./reviewDocuments";
import { useReviewInsightsStore } from "./reviewInsights";
import { useAgentWorkspaceStore } from "./agentWorkspace";
import { reviewInsightsApi } from "../api-review-insights";
import { reviewDocumentsApi } from "../api-review-documents";
import { useSessionStore } from "./session";

const report: ReviewInsightResult = {
  sourceScope: { orgId: 1, marketplace: "amazon.com", asins: ["B0SYNTH001"], sourceType: "synthetic", from: "2026-10-30", to: "2026-11-05", comparison: { from: "2026-10-23", to: "2026-10-29" } },
  generatedAt: "2026-11-05T00:00:00.000Z", taxonomyVersion: "review-voc-v1", sourceType: "synthetic", analysisStatus: "insufficient_evidence",
  labeling: { method: "rule", modelId: null, modelStatus: "not_configured", modelDocumentCount: 0, ruleDocumentCount: 0, fallbackDocumentCount: 0 },
  periods: { current: emptyPeriod("2026-10-30", "2026-11-05"), previous: emptyPeriod("2026-10-23", "2026-10-29") },
  issues: [], qaIssues: [], dataGaps: ["Synthetic fixture only"], hypotheses: [],
};
function emptyPeriod(from: string, to: string): ReviewInsightResult["periods"]["current"] {
  const sample = { scannedDocumentCount: 0, eligibleDocumentCount: 0, duplicateDocumentCount: 0, excludedUnauthorizedCount: 0, excludedRatingCount: 0,
    firstReviewedAt: null, lastReviewedAt: null, latestImportedAt: null, daysWithDocuments: 0, sources: [], coverageStatus: "unknown" as const, completeness: "unknown" as const };
  return { from, to, scannedDocumentCount: 0, candidateTruncated: false, review: { ...sample, documentType: "review" }, qa: { ...sample, documentType: "qa" } };
}
const annotation: ReviewIssueAnnotation = { id: 1, orgId: 1, documentId: 1, documentContentHash: "a".repeat(64), taxonomyVersion: "review-voc-v1",
  issueCode: "water_leak", polarity: "complaint", evidenceQuote: "My countertop is wet.", confidence: null,
  labelingMethod: "human", reviewedBy: 1, modelId: null, revision: 2, createdAt: "2026-11-05T00:00:00.000Z",
  archivedDocument: { id: 1, orgId: 1, marketplace: "amazon.com", asin: "B0SYNTH001", documentType: "review", externalId: "synthetic-manual",
    reviewedAt: "2026-11-01", rating: 1, title: "", content: "My countertop is wet.", sourceType: "synthetic", sourceReference: "synthetic-unit-test",
    authorizationReference: null, importedAt: "2026-11-05T00:00:00.000Z", contentHash: "a".repeat(64) } };

beforeEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); setActivePinia(createPinia()); });
describe("VOC evidence workbench state", () => {
  it("passes explicit scope/comparison/rating and invalidates results when imported text changes", async () => {
    const docs = useReviewDocumentsStore(); docs.from = "2026-10-30"; docs.to = "2026-11-05";
    const store = useReviewInsightsStore(); store.comparisonFrom = "2026-10-23"; store.comparisonTo = "2026-10-29";
    const analyze = vi.spyOn(reviewInsightsApi, "analyze").mockResolvedValue(report);
    await store.analyze();
    expect(analyze.mock.calls[0]?.[0]).toMatchObject({ marketplace: "amazon.com", asins: ["B0SYNTH001"], sourceType: "synthetic", maxRating: 3,
      from: "2026-10-30", to: "2026-11-05", comparison: { from: "2026-10-23", to: "2026-10-29" } });
    expect(store.result).toEqual(report);
    docs.importText = "[]";
    vi.spyOn(reviewDocumentsApi, "import").mockResolvedValue({ inserted: 0, updated: 1 });
    await docs.importDocuments(); expect(store.result).toBeNull();
  });
  it("ignores late analysis and archive responses after scope changes", async () => {
    const store = useReviewInsightsStore();
    let finish!: (value: ReviewInsightResult) => void;
    vi.spyOn(reviewInsightsApi, "analyze").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const pending = store.analyze(); useReviewDocumentsStore().asin = "B000TEST02";
    finish(report); await pending; expect(store.result).toBeNull();
    let finishArchive!: (value: ReviewIssueAnnotation) => void;
    vi.spyOn(reviewInsightsApi, "annotation").mockImplementation(() => new Promise((resolve) => { finishArchive = resolve; }));
    const archive = store.loadAnnotation(1); useReviewDocumentsStore().sourceType = "authorized_import";
    finishArchive(annotation); await archive; expect(store.selectedAnnotation).toBeNull();
  });
  it("saves a human label against its archived hash and requires reanalysis", async () => {
    const store = useReviewInsightsStore();
    vi.spyOn(reviewInsightsApi, "analyze").mockResolvedValue(report); await store.analyze();
    store.beginManualAnnotation(annotation.archivedDocument); store.manualPolarity = "neutral";
    const { archivedDocument: _archive, ...summary } = annotation;
    const save = vi.spyOn(reviewInsightsApi, "annotate").mockResolvedValue(summary as ReviewIssueAnnotationSummary);
    vi.spyOn(reviewInsightsApi, "annotation").mockResolvedValue(annotation);
    await store.saveAnnotation();
    expect(save.mock.calls[0]).toEqual([1, { documentContentHash: "a".repeat(64), issueCode: "water_leak", polarity: "neutral", evidenceQuote: "My countertop is wet.", confidence: null }]);
    expect(store.result).toBeNull(); expect(store.manualDocument).toBeNull(); expect(store.selectedAnnotation).toEqual(annotation);
    expect(store.saveMessage).toContain("重新分析");
  });
  it("keeps save/analysis errors visible and validates incomplete comparison windows locally", async () => {
    // Pin "today": the 7-day current window is derived from the wall clock, so a
    // fixed comparison date only overlaps it on some days of the year.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-21T00:00:00.000Z"));
    const store = useReviewInsightsStore();
    store.comparisonFrom = "2026-10-23";
    const analyze = vi.spyOn(reviewInsightsApi, "analyze");
    await store.analyze(); expect(analyze).not.toHaveBeenCalled(); expect(store.error).toContain("完整填写");
    store.comparisonTo = "2026-11-18";
    await store.analyze(); expect(analyze).not.toHaveBeenCalled(); expect(store.error).toContain("必须早于本期");
    store.comparisonFrom = ""; store.comparisonTo = "";
    useReviewDocumentsStore().from = "2026-11-05"; useReviewDocumentsStore().to = "2026-10-01";
    await store.analyze(); expect(analyze).not.toHaveBeenCalled(); expect(store.error).toContain("开始日期不能晚于结束日期");
    expect(store.analyzing).toBe(false);
    store.beginManualAnnotation(annotation.archivedDocument);
    vi.spyOn(reviewInsightsApi, "annotate").mockRejectedValue(new Error("Review content changed"));
    await store.saveAnnotation(); expect(store.error).toBe("Review content changed"); expect(store.saving).toBe(false);
  });
  it("clears evidence and results when the authenticated tenant changes", async () => {
    const store = useReviewInsightsStore();
    vi.spyOn(reviewInsightsApi, "analyze").mockResolvedValue(report);
    vi.spyOn(reviewInsightsApi, "annotation").mockResolvedValue(annotation);
    await store.analyze(); await store.loadAnnotation(1);
    useSessionStore().organization = { id: 2, name: "Other", plan: "standard", status: "active", createdAt: "2026-11-05", updatedAt: "2026-11-05" };
    expect(store.result).toBeNull(); expect(store.selectedAnnotation).toBeNull();
  });

  it("dispatches VOC scope to the Agent workspace for cross-domain investigation", async () => {
    const store = useReviewInsightsStore();
    vi.spyOn(reviewInsightsApi, "analyze").mockResolvedValue(report);
    await store.analyze();
    const workspace = useAgentWorkspaceStore();
    const startRun = vi.spyOn(workspace, "startRun").mockResolvedValue();
    await store.investigateWithAgent();
    expect(startRun).toHaveBeenCalledWith({
      input: expect.stringContaining("B0SYNTH001"),
      taskType: "investigation",
      freshness: {
        datasets: ["review_text"],
        asin: "B0SYNTH001",
        marketplace: "amazon.com",
        reviewSourceType: "synthetic",
        from: "2026-10-30",
        to: "2026-11-05",
      },
    });
  });
});
