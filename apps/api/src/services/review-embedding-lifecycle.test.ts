import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, initSchema } from "../store.js";
import { reviewInsightInput } from "../test-support/review-insight-fixtures.js";
import { syntheticReviewEmbeddingProvider } from "../test-support/review-embedding-fixtures.js";
import { chunkReviewDocument, reviewDocumentText, reviewEmbeddingInputHash } from "./review-chunking.js";
import { configureReviewEmbeddingProvider, getReviewEmbeddingService } from "./review-embedding-service.js";
import { ReviewEmbeddingError } from "./review-embedding-provider.js";
import { ReviewIndexingService } from "./review-indexing-service.js";
import { ReviewRetrievalService } from "./review-retrieval-service.js";

const scope = { orgId: 1, marketplace: "amazon.com", asins: ["B000TEST01"], sourceType: "synthetic" as const };
describe("incremental Review embedding lifecycle", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  let fixture: ReturnType<typeof syntheticReviewEmbeddingProvider>;
  const index = () => new ReviewIndexingService(store, getReviewEmbeddingService(store).service!).indexDocuments(1, "synthetic", store.listReviewDocuments(scope));
  beforeEach(() => {
    db = new DatabaseSync(":memory:"); initSchema(db); store = createStore(db);
    fixture = syntheticReviewEmbeddingProvider(); configureReviewEmbeddingProvider(store, fixture.provider);
  });
  afterEach(() => { vi.useRealTimers(); db.close(); });

  it("generates document/query embeddings automatically, preserves chunk offsets and caches both", async () => {
    store.importReviewDocuments(1, [reviewInsightInput()]);
    await index();
    const service = new ReviewRetrievalService(store);
    const result = await service.search({ ...scope, query: "puddle", mode: "hybrid" });
    expect(result.mode).toBe("hybrid"); expect(result.embedding?.origin).toBe("generated");
    expect(result.hits).toHaveLength(1); expect(result.hits[0]!.semanticRank).toBe(1);
    const chunk = result.hits[0]!.matchedChunk!;
    expect(reviewDocumentText(result.hits[0]!.document).slice(chunk.startOffset, chunk.endOffset)).toBe(chunk.text);
    expect(fixture.calls).toHaveLength(2);
    expect((await service.search({ ...scope, query: "puddle", mode: "semantic" })).embedding?.origin).toBe("cache");
    store.importReviewDocuments(1, [reviewInsightInput()]); await index();
    expect(fixture.calls).toHaveLength(2);
    const calls = store.listReviewEmbeddingCalls({ ...scope, ...fixture.provider.profile });
    expect(calls).toHaveLength(2); expect(calls.every((call) => call.inputTokens === null && call.estimatedCostUsd === null)).toBe(true);
  });
  it("invalidates changed original hashes while reusing unchanged chunk inputs", async () => {
    store.importReviewDocuments(1, [reviewInsightInput()]); await index();
    const old = store.listReviewEmbeddingCandidates(scope, fixture.provider.profile)[0]!;
    store.importReviewDocuments(1, [reviewInsightInput({ content: "The machine is noisy." })]);
    expect(store.getReviewEmbeddingIndexStatus(scope, fixture.provider.profile).totals.stale).toBe(1);
    expect(store.listReviewEmbeddingCandidates(scope, fixture.provider.profile)).toEqual([]);
    await index();
    const updated = store.listReviewEmbeddingCandidates(scope, fixture.provider.profile)[0]!;
    expect(updated.documentContentHash).not.toBe(old.documentContentHash);
    expect(store.getReviewEmbeddingIndexStatus(scope, fixture.provider.profile).totals.indexed).toBe(1);
    expect(fixture.calls).toHaveLength(2);
  });
  it("batches at most 16 inputs and bounds concurrent provider calls to two", async () => {
    let active = 0, maximum = 0;
    const original = fixture.provider.embed;
    fixture.provider.embed = async (inputs, signal) => {
      active += 1; maximum = Math.max(maximum, active);
      try { await Promise.resolve(); return await original(inputs, signal); } finally { active -= 1; }
    };
    store.importReviewDocuments(1, Array.from({ length: 36 }, (_, number) => reviewInsightInput({ externalId: `batch-${number}`, content: `Synthetic original ${number}: leaking lid.` })));
    await index();
    expect(fixture.calls.map((batch) => batch.length).sort((a, b) => a - b)).toEqual([4, 16, 16]);
    expect(maximum).toBeLessThanOrEqual(2); expect(maximum).toBe(2);
    expect(store.getReviewEmbeddingIndexStatus({ ...scope, limit: 1 }, fixture.provider.profile)).toMatchObject({ totalDocuments: 36, totals: { indexed: 36 } });
  });
  it("keeps partially embedded documents out of retrieval and retries only missing vectors", async () => {
    const content = Array.from({ length: 18 }, (_, number) => `part-${number} ${"x".repeat(1080)}.\n\n`).join("");
    store.importReviewDocuments(1, [reviewInsightInput({ content })]);
    const original = fixture.provider.embed;
    let attempts = 0;
    fixture.provider.embed = async (inputs, signal) => {
      attempts += 1;
      if (attempts === 2) throw new ReviewEmbeddingError("http_400");
      return original(inputs, signal);
    };
    await index();
    expect(store.getReviewEmbeddingIndexStatus(scope, fixture.provider.profile).totals.failed).toBe(1);
    expect(store.listReviewEmbeddingCandidates(scope, fixture.provider.profile)).toEqual([]);
    fixture.provider.embed = original; await index();
    expect(store.getReviewEmbeddingIndexStatus(scope, fixture.provider.profile).totals.indexed).toBe(1);
    expect(fixture.calls.map((batch) => batch.length)).toEqual([16, 2]);
    expect(store.listReviewEmbeddingCandidates(scope, fixture.provider.profile)).toHaveLength(18);
  });
  it("respects organization/site/ASIN/source filters before automatic query requests", async () => {
    store.importReviewDocuments(1, [reviewInsightInput()]); await index();
    const other = store.createOrganization({ name: "Other embedding tenant" });
    const service = new ReviewRetrievalService(store);
    for (const patch of [{ orgId: other.id }, { marketplace: "amazon.co.uk" }, { asins: ["B000TEST02"] }, { sourceType: "authorized_import" as const }, { from: "2020-01-01", to: "2020-01-02" }]) {
      const result = await service.search({ ...scope, ...patch, query: "puddle", mode: "hybrid" });
      expect(result.mode).toBe("keyword"); expect(result.hits).toEqual([]); expect(result.embedding?.fallbackReason).toBe("no_ready_index");
    }
    expect(fixture.calls).toHaveLength(1);
  });
  it("separates provider/model/dimension/schema versions instead of using incompatible vectors", async () => {
    store.importReviewDocuments(1, [reviewInsightInput()]); await index();
    for (const patch of [{ providerId: "different-provider" }, { model: "different-model" }, { dimension: 4 }, { schemaVersion: "review-chunks-v2" }]) {
      const next = syntheticReviewEmbeddingProvider(patch); configureReviewEmbeddingProvider(store, next.provider);
      const result = await new ReviewRetrievalService(store).search({ ...scope, query: "leaking", mode: "hybrid" });
      expect(result.mode).toBe("keyword"); expect(next.calls).toHaveLength(0);
      expect(store.getReviewEmbeddingIndexStatus(scope, next.provider.profile).totals.missing).toBe(1);
    }
  });
  it("does not send unauthorized original text or break a long QA pair", async () => {
    store.importReviewDocuments(1, [reviewInsightInput({ documentType: "qa", content: "long pair ".repeat(250) }),
      reviewInsightInput({ sourceType: "authorized_import", authorizationReference: "test-only-reference" })]);
    db.prepare("UPDATE competitor_review_documents SET authorization_reference = NULL WHERE source_type = ?").run("authorized_import");
    await index();
    const authorized = store.listReviewDocuments({ ...scope, sourceType: "authorized_import" });
    await new ReviewIndexingService(store, getReviewEmbeddingService(store).service!).indexDocuments(1, "authorized_import", authorized);
    expect(fixture.calls).toHaveLength(0);
    expect(store.getReviewEmbeddingIndexStatus(scope, fixture.provider.profile).documents[0]!.errorCode).toBe("qa_pair_too_long");
    const result = await new ReviewRetrievalService(store).search({ ...scope, sourceType: "authorized_import", query: "leaking", mode: "hybrid" });
    expect(result.hits).toEqual([]);
  });
  it("guards expired cache writers and rejects incomplete publication atomically", () => {
    store.importReviewDocuments(1, [reviewInsightInput({ content: `${"synthetic text. ".repeat(180)}` })]);
    const doc = store.listReviewDocuments(scope)[0]!; const chunks = chunkReviewDocument(doc);
    const key = { ...scope, ...fixture.provider.profile, inputHash: chunks[0]!.inputHash };
    const old = store.claimReviewEmbeddingCache(key, "old-owner", "2000-01-01T00:00:00.000Z");
    const current = store.claimReviewEmbeddingCache(key, "current-owner", "2999-01-01T00:00:00.000Z");
    expect(old.id).toBe(current.id);
    expect(store.completeReviewEmbeddingCache(1, old.id, "old-owner", [1, 0, 0])).toBe(false);
    expect(store.claimReviewEmbeddingCache(key, "third-owner", "2999-01-01T00:00:00.000Z").state).toBe("busy");
    expect(store.completeReviewEmbeddingCache(1, current.id, "current-owner", [1, 0, 0])).toBe(true);
    const prepared = store.prepareReviewEmbeddingIndex(1, doc.id, doc.contentHash, fixture.provider.profile);
    expect(() => store.publishReviewEmbeddingIndex(1, prepared.id, [{ ...chunks[0]!, cacheId: current.id }])).toThrow(/incomplete/);
    expect(store.listReviewEmbeddingCandidates(scope, fixture.provider.profile)).toEqual([]);
  });
  it("logs known usage/rate estimates, retries explicit transient failures, and reuses successful cache", async () => {
    store.importReviewDocuments(1, [reviewInsightInput()]);
    fixture.provider.usdPerMillionInputTokens = 1.5;
    let attempts = 0;
    fixture.provider.embed = async () => {
      if (++attempts === 1) throw new ReviewEmbeddingError("http_429", true);
      return { vectors: [[1, 0, 0]], usage: { inputTokens: 10, totalTokens: 10 } };
    };
    vi.useFakeTimers(); const pending = index(); await vi.advanceTimersByTimeAsync(500); await pending;
    const calls = store.listReviewEmbeddingCalls({ ...scope, ...fixture.provider.profile });
    expect(calls).toHaveLength(2);
    expect(calls.find((call) => call.status === "failed")).toMatchObject({ inputTokens: null, estimatedCostUsd: null, errorCode: "http_429" });
    expect(calls.find((call) => call.status === "succeeded")).toMatchObject({ inputTokens: 10, usdPerMillionInputTokens: 1.5, estimatedCostUsd: 0.000015 });
    await index(); expect(attempts).toBe(2);
  });
  it("does not automatically repeat an ambiguous timeout and permits a later explicit indexing retry", async () => {
    store.importReviewDocuments(1, [reviewInsightInput()]);
    const original = fixture.provider.embed;
    let attempts = 0;
    fixture.provider.embed = () => { attempts += 1; return new Promise(() => {}); };
    vi.useFakeTimers(); const pending = index(); await vi.advanceTimersByTimeAsync(10_000); await pending;
    expect(attempts).toBe(1);
    expect(store.getReviewEmbeddingIndexStatus(scope, fixture.provider.profile).documents[0]).toMatchObject({ state: "failed", errorCode: "timeout_outcome_unknown" });
    fixture.provider.embed = original; await index();
    expect(store.getReviewEmbeddingIndexStatus(scope, fixture.provider.profile).totals.indexed).toBe(1);
  });
  it("shares exact-input cache only inside the same organization and synthetic/authorized source", async () => {
    const service = getReviewEmbeddingService(store).service!;
    const text = "synthetic identical input";
    const other = store.createOrganization({ name: "Other cache tenant" });
    await service.embed(1, "synthetic", "document", [text]);
    await service.embed(1, "synthetic", "query", [text]);
    await service.embed(1, "authorized_import", "document", [text]);
    await service.embed(other.id, "synthetic", "document", [text]);
    expect(fixture.calls).toHaveLength(3);
    const key = { ...fixture.provider.profile, orgId: 1, sourceType: "synthetic" as const, inputHash: reviewEmbeddingInputHash(text) };
    const cached = store.claimReviewEmbeddingCache(key, "reader", "2999-01-01T00:00:00.000Z");
    expect(cached.state).toBe("ready");
    expect(store.completeReviewEmbeddingCache(other.id, cached.id, "reader", [1, 0, 0])).toBe(false);
  });
  it("publishes against the original hash only and supports repeated schema initialization/reset", async () => {
    store.importReviewDocuments(1, [reviewInsightInput()]);
    const original = fixture.provider.embed;
    fixture.provider.embed = async (inputs, signal) => {
      store.importReviewDocuments(1, [reviewInsightInput({ content: "Changed original text." })]);
      return original(inputs, signal);
    };
    await index(); expect(store.listReviewEmbeddingCandidates(scope, fixture.provider.profile)).toEqual([]);
    const before = store.listReviewDocuments(scope); initSchema(db); initSchema(db); expect(store.listReviewDocuments(scope)).toEqual(before);
    expect(() => store.reset()).not.toThrow();
  });
});
