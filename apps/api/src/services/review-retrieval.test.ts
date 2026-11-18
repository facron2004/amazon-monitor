import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ReviewDocumentInput, ReviewSearchInput, AgentRunOutput } from "@amazon-monitor/shared";
import { verifyAgentReportEvidence } from "@amazon-monitor/shared";
import { createStore, initSchema } from "../store.js";
import { ReviewRetrievalService, cosine } from "./review-retrieval-service.js";
import { StoreAgentToolBackend } from "./agent-tool-backend.js";
import { buildReviewEvidenceEnvelope } from "./review-evidence-envelope.js";
import { AgentOsWorkflowRunner } from "../agent-os/workflow-runner.js";

describe("competitor Review/QA evidence", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  const search: ReviewSearchInput = { orgId: 1, marketplace: "amazon.com", asins: ["B0SYNTH001"], sourceType: "synthetic", query: "leaking lid" };
  const document = (patch: Partial<ReviewDocumentInput> = {}): ReviewDocumentInput => ({ marketplace: "www.amazon.com", asin: "B0SYNTH001",
    documentType: "review", externalId: "r-1", rating: 1, reviewedAt: "2026-10-01", title: "Leaking lid",
    content: "The lid leaks when the bottle is tilted. 瓶盖漏水。", sourceType: "synthetic", sourceReference: "synthetic-unit-test",
    authorizationReference: null, embedding: { model: "synthetic-2", vector: [1, 0] }, ...patch });
  beforeEach(() => { db = new DatabaseSync(":memory:"); initSchema(db); store = createStore(db); });
  afterEach(() => db.close());

  it("deduplicates stable IDs and updates FTS, provenance, hash and embedding atomically", () => {
    expect(store.importReviewDocuments(1, [document()])).toEqual({ inserted: 1, updated: 0 });
    const first = store.listReviewDocuments(search)[0]!;
    expect(store.searchReviewDocuments(search, "leaking")).toHaveLength(1);
    expect(store.importReviewDocuments(1, [document({ title: "Broken handle", content: "The handle broke during use.", embedding: null })])).toEqual({ inserted: 0, updated: 1 });
    const updated = store.listReviewDocuments(search)[0]!;
    expect(updated.id).toBe(first.id); expect(updated.contentHash).not.toBe(first.contentHash); expect(updated.embedding).toBeNull();
    expect(store.searchReviewDocuments(search, "leaking")).toHaveLength(0);
    store.rebuildReviewDocumentIndex();
    expect(store.searchReviewDocuments(search, "broken")).toHaveLength(1);
    expect(() => store.importReviewDocuments(1, [document({ externalId: "new" }), document({ sourceType: "authorized_import" })])).toThrow(/authorization/);
    expect(store.listReviewDocuments(search)).toHaveLength(1);
  });

  it("isolates organization, market, ASIN, source, dates, rating and kind before both retrieval paths", async () => {
    const other = store.createOrganization({ name: "Other" });
    store.importReviewDocuments(1, [document(), document({ marketplace: "amazon.co.uk" }), document({ asin: "B0SYNTH002" }),
      document({ sourceType: "authorized_import", authorizationReference: "unit-license" }),
      document({ externalId: "old", reviewedAt: "2025-01-01" }), document({ externalId: "high", rating: 5 }), document({ documentType: "qa" })]);
    store.importReviewDocuments(other.id, [document()]);
    const service = new ReviewRetrievalService(store);
    for (const mode of ["keyword", "semantic", "hybrid"] as const) {
      const result = await service.search({ ...search, mode, queryEmbedding: { model: "synthetic-2", vector: [1, 0] },
        documentType: "review", from: "2026-10-01", to: "2026-10-01", maxRating: 2 });
      expect(result.hits.map((hit) => hit.document.externalId)).toEqual(["r-1"]);
      expect(result.hits[0]!.document.orgId).toBe(1);
    }
    expect(store.listReviewDocuments({ ...search, asins: [] })).toEqual([]);
    expect(store.getReviewDocument(store.listReviewDocuments(search)[0]!.id, other.id)).toBeNull();
  });

  it("uses bounded parameterized FTS for Chinese words and FTS syntax-like user input", () => {
    store.importReviewDocuments(1, [document()]);
    expect(store.searchReviewDocuments(search, "瓶盖")).toHaveLength(1);
    expect(() => store.searchReviewDocuments(search, '" OR * - NEAR(lid)')).not.toThrow();
    expect(store.listReviewDocuments({ ...search, limit: 1, offset: 1 })).toEqual([]);
    store.reset();
    expect(store.searchReviewDocuments(search, "lid")).toEqual([]);
  });

  it("computes cosine and RRF, reports fallbacks and rejects reranker IDs outside candidates", async () => {
    store.importReviewDocuments(1, [document(), document({ externalId: "handle", title: "Handle", content: "Handle snapped.", embedding: { model: "synthetic-2", vector: [0, 1] } })]);
    const result = await new ReviewRetrievalService(store).search({ ...search, mode: "hybrid", queryEmbedding: { model: "synthetic-2", vector: [1, 0] } });
    expect(result.hits[0]).toMatchObject({ keywordRank: 1, semanticRank: 1, score: 2 / 61 });
    expect(result.hits).toHaveLength(1);
    expect(cosine([1, 0], [0, 1])).toBe(0); expect(cosine([0], [0])).toBeNull(); expect(cosine([NaN], [1])).toBeNull();
    expect((await new ReviewRetrievalService(store).search({ ...search, mode: "hybrid" })).mode).toBe("keyword");
    expect((await new ReviewRetrievalService(store).search({ ...search, mode: "hybrid", queryEmbedding: { model: "wrong-model", vector: [1] } })).mode).toBe("keyword");
    await expect(new ReviewRetrievalService(store, async () => [{ id: 9999, score: 1 }]).search(search)).rejects.toThrow(/out-of-scope/);
    const reverse = await new ReviewRetrievalService(store, async (_query, rows) => rows.map((row) => ({ id: row.id, score: -row.id }))).search(search);
    expect(reverse.hits).toHaveLength(1);
  });

  it("binds synthetic scope and caller-supplied vectors outside the model tool input", async () => {
    store.importReviewDocuments(1, [document()]);
    const backend = new StoreAgentToolBackend(store);
    const input = { marketplace: search.marketplace, asins: search.asins, query: search.query };
    const context = { orgId: 1, userId: 1, runId: 1 };
    expect((await backend.execute("search_review_evidence", input, context)).evidenceRefs).toEqual([]);
    const result = await backend.execute("search_review_evidence", input, { ...context, reviewSourceType: "synthetic",
      reviewQueryEmbedding: { query: search.query, model: "synthetic-2", vector: [1, 0] } });
    expect(result.evidenceRecords?.[0]?.review?.content).toContain("lid leaks");
    expect(result.data).toMatchObject({ mode: "hybrid" });
    await expect(backend.execute("search_review_evidence", { ...input, queryEmbedding: { model: "invented", vector: [1] } }, context)).rejects.toThrow();
  });

  it("verifies exact text quotes and preserves the original corpus version after reimport", () => {
    store.importReviewDocuments(1, [document()]);
    const envelope = buildReviewEvidenceEnvelope(store.listReviewDocuments(search), {});
    const reference = envelope.evidenceRefs[0]!;
    const quote = "The lid leaks when the bottle is tilted.";
    const output: AgentRunOutput = { schemaVersion: 2, reportStatus: "complete", summary: "Review evidence", freshness: envelope.freshness,
      riskNotes: [], recommendedActions: [], conclusions: [{ kind: "fact", facts: [], textFacts: [{ evidenceId: reference.id, quote }], text: quote,
        scope: { marketplace: "amazon.com", asin: "B0SYNTH001", categoryId: null, categoryName: null, from: "2026-10-01", to: "2026-10-01" },
        evidenceRefs: [reference], snapshotRefs: [reference], confidence: 0.8 }] };
    const session = store.createAgentSession({ orgId: 1, userId: 1, title: "Review" });
    const run = store.createAgentRun({ orgId: 1, userId: 1, sessionId: session.id, input: "差评主题", taskType: "investigation", model: "test", fallbackModel: "test" });
    const call = store.createAgentToolCall({ runId: run.id, toolName: "search_review_evidence", arguments: {} });
    store.completeAgentToolCall(call.id, { status: "completed", result: envelope });
    const verify = () => verifyAgentReportEvidence(output, store.listAgentToolCalls(run.id), { reviewSourceType: "synthetic", requestInput: "差评主题" });
    expect(verify().valid).toBe(true); expect(verify().output.conclusions[0]!.text).toContain("合成数据");
    expect(verifyAgentReportEvidence(output, store.listAgentToolCalls(run.id)).valid).toBe(false);
    store.importReviewDocuments(1, [document({ content: "New content differs from the archived passage." })]);
    expect(verify().valid).toBe(true);
    output.conclusions[0]!.textFacts![0]!.quote = "The product causes severe injury.";
    expect(verify().issues).toContainEqual({ code: "quote_mismatch", conclusionIndex: 0 });
  });

  it("pauses a review workflow, rechecks imports on resume and keeps synthetic artifacts out of real proposals", async () => {
    const runner = new AgentOsWorkflowRunner(store);
    const waiting = await runner.start({ organizationId: 1, workflowId: "review-voc-remediation", triggerType: "MANUAL",
      input: { marketplace: search.marketplace, asins: search.asins, sourceType: search.sourceType, query: search.query } });
    expect(waiting.run.status).toBe("WAITING"); expect(waiting.snapshot.pending?.nodeId).toBe("review-evidence");
    await expect(runner.resume({ organizationId: 1, runId: waiting.run.id })).rejects.toThrow(/still missing/);
    store.importReviewDocuments(1, [document()]);
    const approval = await runner.resume({ organizationId: 1, runId: waiting.run.id });
    expect(approval.snapshot.pending?.kind).toBe("approval");
    expect(approval.snapshot.evidence[0]!.kind).toBe("review_document");
    const completed = await runner.resume({ organizationId: 1, runId: waiting.run.id, input: { approval: "approved" } });
    expect(completed.run.status).toBe("COMPLETED"); expect(completed.actionProposals).toHaveLength(0); expect(completed.memories).toHaveLength(0);
  });

  it("executes analyze_review_insights tool and emits review_voc_insight and review_document evidence records", async () => {
    store.importReviewDocuments(1, [
      document({ externalId: "r-leak-1", reviewedAt: "2026-10-01" }),
      document({ externalId: "r-noise-1", reviewedAt: "2026-10-02", title: "Too loud", content: "Very loud noise when making ice. 噪音很大。" }),
    ]);
    const backend = new StoreAgentToolBackend(store);
    const envelope = await backend.execute(
      "analyze_review_insights",
      { marketplace: "amazon.com", asins: ["B0SYNTH001"], from: "2026-09-26", to: "2026-10-02", maxRating: 3 },
      { orgId: 1, userId: 1, runId: 1, reviewSourceType: "synthetic" },
    );
    const vocRecords = (envelope.evidenceRecords ?? []).filter((r) => r.recordType === "review_voc_insight");
    const docRecords = (envelope.evidenceRecords ?? []).filter((r) => r.recordType === "review_document");
    expect(vocRecords.map((r) => r.vocInsight?.issueCode)).toEqual(expect.arrayContaining(["water_leak", "noise"]));
    expect(vocRecords[0]?.values).toMatchObject({ matchedDocumentCount: 1, eligibleDocumentCount: 2 });
    expect(docRecords.length).toBeGreaterThanOrEqual(2);
    expect(envelope.warnings).toContain("合成数据，仅用于开发验收，不能作为真实竞品结论或执行依据。");
  });
});
