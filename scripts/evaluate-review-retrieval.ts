import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createStore, initSchema } from "../apps/api/src/store.js";
import { ReviewRetrievalService, cosine } from "../apps/api/src/services/review-retrieval-service.js";
import { reviewSearchTokens } from "../apps/api/src/services/review-search-text.js";
import { reviewRetrievalFixture } from "./fixtures/review-retrieval.js";

process.env.NODE_ENV = "test";
const db = new DatabaseSync(":memory:");
try {
  initSchema(db);
  const store = createStore(db);
  const fixture = reviewRetrievalFixture();
  store.importReviewDocuments(1, fixture.documents);
  const summaries = [];
  for (const variant of ["keyword", "semantic", "hybrid", "hybrid+rerank"] as const) {
    const rows: Array<{ id: string; query: string; expected: string[]; retrieved: string[]; recall5: number; recall10: number;
      mrr10: number; durationMs: number; citationCount: number; usableCitationCount: number }> = [];
    for (const sample of fixture.cases) {
      const reranker = variant !== "hybrid+rerank" ? undefined : async (query: string, documents: ReturnType<typeof store.listReviewDocuments>) => {
        const terms = new Set(reviewSearchTokens(query.toLowerCase()));
        return documents.map((document) => ({ id: document.id, score:
          (document.embedding ? cosine(document.embedding.vector, sample.vector) ?? 0 : 0)
          + reviewSearchTokens(`${document.title} ${document.content}`.toLowerCase()).filter((term) => terms.has(term)).length * 0.01 }));
      };
      const start = performance.now();
      const result = await new ReviewRetrievalService(store, reranker).search({ orgId: 1, marketplace: "amazon.com", asins: ["B0SYNTH001"],
        sourceType: "synthetic", query: sample.query, mode: variant === "hybrid+rerank" ? "hybrid" : variant, limit: 10,
        queryEmbedding: { model: "synthetic-topic-vector-v1", vector: sample.vector } });
      const ids = result.hits.map((hit) => hit.document.externalId);
      const recall = (k: number) => ids.slice(0, k).filter((id) => sample.relevantExternalIds.includes(id)).length / sample.relevantExternalIds.length;
      const rank = ids.findIndex((id) => sample.relevantExternalIds.includes(id));
      rows.push({ id: sample.id, query: sample.query, expected: sample.relevantExternalIds, retrieved: ids, recall5: recall(5), recall10: recall(10),
        mrr10: rank < 0 ? 0 : 1 / (rank + 1), durationMs: performance.now() - start,
        citationCount: result.hits.length, usableCitationCount: result.hits.filter((hit) => store.getReviewDocument(hit.document.id, 1)?.contentHash === hit.document.contentHash).length });
    }
    const totalCitations = rows.reduce((sum, row) => sum + row.citationCount, 0);
    const average = (field: "recall5" | "recall10" | "mrr10" | "durationMs") => rows.reduce((sum, row) => sum + row[field], 0) / rows.length;
    summaries.push({ variant, queryCount: rows.length, recall5: average("recall5"), recall10: average("recall10"), mrr10: average("mrr10"),
      averageDurationMs: average("durationMs"), citationUsability: totalCitations ? rows.reduce((sum, row) => sum + row.usableCitationCount, 0) / totalCitations : null, rows });
  }
  mkdirSync("output", { recursive: true });
  writeFileSync("output/review-retrieval-evaluation.json", JSON.stringify({ dataset: "synthetic-review-retrieval-v1", synthetic: true,
    limitations: "72 authored queries, 36 documents, orthogonal topic vectors and a deterministic test reranker; no real embeddings, LLM calls, human blind labels, or production quality claims.", summaries }, null, 2));
  console.log(JSON.stringify(summaries.map(({ rows: _rows, ...summary }) => summary), null, 2));
} finally { db.close(); }
