import assert from "node:assert/strict";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import type { ReviewSearchInput } from "@amazon-monitor/shared";
import { createStore, initSchema } from "../apps/api/src/store.js";
import { ReviewRetrievalService, cosine } from "../apps/api/src/services/review-retrieval-service.js";
import { createOpenAICompatibleEmbeddingProvider } from "../apps/api/src/services/review-embedding-provider.js";
import { configureReviewEmbeddingProvider, getReviewEmbeddingService } from "../apps/api/src/services/review-embedding-service.js";
import { ReviewIndexingService } from "../apps/api/src/services/review-indexing-service.js";
import { reviewDocumentText } from "../apps/api/src/services/review-chunking.js";
import { reviewSearchTokens } from "../apps/api/src/services/review-search-text.js";
import { reviewRetrievalFixture } from "./fixtures/review-retrieval.js";

// This local HTTP fixture tests the production adapter and lifecycle, not model quality.
process.env.NODE_ENV = "test";
const fixture = reviewRetrievalFixture();
const vectors = new Map<string, number[]>(fixture.documents.map((document) => [reviewDocumentText(document), document.embedding!.vector]));
fixture.cases.forEach((sample) => vectors.set(sample.query, sample.vector));
const model = "synthetic-topic-vector-v2";
const batches: number[] = [];
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.method, "POST"); assert.equal(request.url, "/v1/embeddings");
    let body = "";
    for await (const chunk of request) body += String(chunk);
    const input = JSON.parse(body) as { model: string; input: string[]; encoding_format: string };
    assert.equal(input.model, model); assert.equal(input.encoding_format, "float"); assert(Array.isArray(input.input));
    assert(input.input.length <= 16);
    const data = input.input.map((text, index) => { const embedding = vectors.get(text); assert(embedding, "Unknown synthetic input"); return { index, embedding }; });
    batches.push(input.input.length);
    response.writeHead(200, { "Content-Type": "application/json" });
    // Deliberately reverse response order and omit usage; neither order nor usage may be assumed.
    response.end(JSON.stringify({ model, data: data.reverse() }));
  } catch { response.writeHead(400); response.end("Synthetic fixture input rejected"); }
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const db = new DatabaseSync(":memory:");
try {
  const address = server.address(); assert(address && typeof address === "object");
  initSchema(db); const store = createStore(db);
  const provider = createOpenAICompatibleEmbeddingProvider({ baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "synthetic-local-fixture-only",
    model, dimension: 12, usdPerMillionInputTokens: null });
  configureReviewEmbeddingProvider(store, provider);
  store.importReviewDocuments(1, fixture.documents.map((document) => ({ ...document, embedding: null })));
  const documents = store.listReviewDocuments({ orgId: 1, sourceType: "synthetic", limit: 100 });
  assert.equal(documents.length, 36); assert(documents.every((document) => document.embedding === null));
  const service = getReviewEmbeddingService(store).service; assert(service);
  const indexer = new ReviewIndexingService(store, service);
  await indexer.indexDocuments(1, "synthetic", documents);
  const scope = { orgId: 1, marketplace: "amazon.com", asins: ["B0SYNTH001"], sourceType: "synthetic" as const };
  assert.equal(store.getReviewEmbeddingIndexStatus(scope, provider.profile).totals.indexed, 36);
  const documentRequests = batches.length;
  await indexer.indexDocuments(1, "synthetic", documents);
  assert.equal(batches.length, documentRequests, "Identical imports must not re-embed");

  const summaries = [];
  for (const variant of ["keyword", "semantic", "hybrid", "hybrid+fixture-rerank"] as const) {
    const rows: Array<{ id: string; retrieved: string[]; recall5: number; recall10: number; mrr10: number; durationMs: number;
      citationCount: number; readableCitationCount: number; mode: string; embeddingOrigin: string | null; estimatedCostUsd: null; costStatus: string }> = [];
    for (const sample of fixture.cases) {
      const reranker = variant !== "hybrid+fixture-rerank" ? undefined : async (query: string, candidates: typeof documents) => {
        const terms = new Set(reviewSearchTokens(query.toLowerCase()));
        return candidates.map((document) => ({ id: document.id, score: (cosine(vectors.get(reviewDocumentText(document))!, sample.vector) ?? 0)
          + reviewSearchTokens(reviewDocumentText(document).toLowerCase()).filter((term) => terms.has(term)).length * 0.01 }));
      };
      const start = performance.now();
      const result = await new ReviewRetrievalService(store, reranker).search({ ...scope, query: sample.query, limit: 10,
        mode: variant === "hybrid+fixture-rerank" ? "hybrid" : variant });
      const durationMs = performance.now() - start;
      const ids = result.hits.map((hit) => hit.document.externalId);
      const recall = (k: number) => ids.slice(0, k).filter((id) => sample.relevantExternalIds.includes(id)).length / sample.relevantExternalIds.length;
      const rank = ids.findIndex((id) => sample.relevantExternalIds.includes(id));
      const readable = result.hits.filter((hit) => {
        const original = store.getReviewDocument(hit.document.id, 1);
        return original?.contentHash === hit.document.contentHash && (!hit.matchedChunk
          || reviewDocumentText(original).slice(hit.matchedChunk.startOffset, hit.matchedChunk.endOffset) === hit.matchedChunk.text);
      }).length;
      rows.push({ id: sample.id, retrieved: ids, recall5: recall(5), recall10: recall(10), mrr10: rank < 0 ? 0 : 1 / (rank + 1), durationMs,
        citationCount: ids.length, readableCitationCount: readable, mode: result.mode, embeddingOrigin: result.embedding?.origin ?? null,
        estimatedCostUsd: null, costStatus: "unknown_usage_and_rate" });
    }
    const durations = rows.map((row) => row.durationMs).sort((left, right) => left - right);
    const average = (field: "recall5" | "recall10" | "mrr10") => rows.reduce((sum, row) => sum + row[field], 0) / rows.length;
    const citationCount = rows.reduce((sum, row) => sum + row.citationCount, 0);
    const readableCitationCount = rows.reduce((sum, row) => sum + row.readableCitationCount, 0);
    summaries.push({ variant, queryCount: rows.length, recall5: average("recall5"), recall10: average("recall10"), mrr10: average("mrr10"),
      p50Ms: durations[Math.ceil(durations.length * 0.5) - 1], p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
      citationCount, readableCitationCount, citationReturnRate: citationCount ? readableCitationCount / citationCount : null, rows });
  }
  const excludedScopes: Array<Partial<ReviewSearchInput>> = [
    { orgId: 2 }, { marketplace: "amazon.co.jp" }, { asins: ["B0SYNTH999"] }, { sourceType: "authorized_import" },
    { from: "2027-01-01" }, { to: "2020-01-01" },
  ];
  let scopeFilterErrors = 0;
  const beforeScopeChecks = batches.length;
  for (const excluded of excludedScopes) {
    const result = await new ReviewRetrievalService(store).search({ ...scope, query: fixture.cases[0]!.query, mode: "hybrid", ...excluded });
    if (result.hits.length) scopeFilterErrors += 1;
  }
  assert.equal(scopeFilterErrors, 0); assert.equal(batches.length, beforeScopeChecks, "Excluded scope must not call provider");
  const calls = store.listReviewEmbeddingCalls({ orgId: 1, sourceType: "synthetic", ...provider.profile, limit: 1000 });
  assert(calls.every((call) => call.inputTokens === null && call.estimatedCostUsd === null));
  const report = { dataset: "synthetic-review-embedding-lifecycle-v1", generatedAt: new Date().toISOString(), synthetic: true, realModelCalls: 0,
    model, documentCount: documents.length, queryCount: fixture.cases.length, documentRequests, httpRequests: batches.length, batchSizes: batches,
    repeatedIndexRequests: 0, scopeFilterChecks: excludedScopes.length, scopeFilterErrors, scopeFilterErrorRate: scopeFilterErrors / excludedScopes.length,
    inputTokens: null, usdPerMillionInputTokens: null, estimatedCostUsd: null, costStatus: "unknown_usage_and_rate",
    limitations: "Authored orthogonal vectors returned over loopback HTTP; no real model, human blind labels, real reranker or business validation. Semantic queries populate cache reused by subsequent variants; fixture latency is not a production benchmark. Citation rate checks readable originals and exact offsets, not claims in an Agent report.", summaries };
  mkdirSync("output", { recursive: true });
  writeFileSync("output/review-embedding-evaluation.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, batchSizes: undefined, summaries: summaries.map(({ rows: _rows, ...summary }) => summary) }, null, 2));
} finally {
  db.close();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
