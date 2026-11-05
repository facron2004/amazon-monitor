import type { ReviewSearchInput, ReviewSearchResult, ReviewSearchHit, CompetitorReviewDocument, ReviewEmbeddingSearchInfo, ReviewMatchedChunk } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { generateReviewQueryEmbedding } from "./review-query-embedding.js";
import { reviewDocumentText, reviewEmbeddingInputHash } from "./review-chunking.js";

export type ReviewReranker = (query: string, documents: CompetitorReviewDocument[]) => Promise<Array<{ id: number; score: number }>>;

export class ReviewRetrievalService {
  constructor(private readonly store: Store, private readonly reranker?: ReviewReranker) {}

  async search(input: ReviewSearchInput): Promise<ReviewSearchResult> {
    const limit = Math.min(50, Math.max(1, Math.floor(input.limit ?? 10)));
    const requestedMode = input.mode ?? "keyword";
    let mode = requestedMode;
    const warnings: string[] = [];
    let candidateTruncated = false;
    let embeddingInfo: ReviewEmbeddingSearchInfo | undefined;
    let matchingCount = 0;
    let semantic: Array<{ document: CompetitorReviewDocument; score: number; matchedChunk?: ReviewMatchedChunk }> = [];
    const authorized = (document: CompetitorReviewDocument) => document.sourceType !== "authorized_import" || Boolean(document.authorizationReference?.trim());
    if (requestedMode !== "keyword" && input.queryEmbedding) {
      const candidates = this.store.listReviewDocuments({ ...input, limit: 1000 });
      candidateTruncated = candidates.length === 1000;
      const embedding = input.queryEmbedding;
      const matching = candidates.filter((document) => authorized(document) && document.embedding?.model === embedding.model && document.embedding.vector.length === embedding.vector.length);
      matchingCount = matching.length;
      semantic = matching.flatMap((document) => {
        const score = cosine(document.embedding!.vector, embedding.vector);
        return score === null || score <= 0 ? [] : [{ document, score }];
      });
      embeddingInfo = { origin: "provided", profile: null, fallbackReason: null, callIds: [] };
    } else if (requestedMode !== "keyword") {
      const generated = await generateReviewQueryEmbedding(this.store, input);
      embeddingInfo = generated.info; candidateTruncated = generated.candidateTruncated;
      if (!generated.vector) {
        mode = "keyword";
        warnings.push(`自动查询向量不可用（${generated.info.fallbackReason ?? "unavailable"}），已回退全文检索；未执行语义检索。`);
      } else {
        matchingCount = generated.candidates.length;
        const best = new Map<number, { document: CompetitorReviewDocument; score: number; matchedChunk: ReviewMatchedChunk }>();
        const documents = new Map<number, CompetitorReviewDocument | null>();
        for (const candidate of generated.candidates) {
          if (!documents.has(candidate.documentId)) documents.set(candidate.documentId, this.store.getReviewDocument(candidate.documentId, input.orgId));
          const document = documents.get(candidate.documentId);
          if (!document || document.contentHash !== candidate.documentContentHash || !authorized(document)) continue;
          const text = reviewDocumentText(document).slice(candidate.startOffset, candidate.endOffset);
          if (reviewEmbeddingInputHash(text) !== candidate.inputHash) continue;
          const score = cosine(candidate.vector, generated.vector);
          if (score === null || score <= 0 || score <= (best.get(document.id)?.score ?? 0)) continue;
          best.set(document.id, { document, score, matchedChunk: { id: candidate.id, indexId: candidate.indexId, chunkIndex: candidate.chunkIndex,
            startOffset: candidate.startOffset, endOffset: candidate.endOffset, text, offsetBasis: "title_newline_content_utf16", schemaVersion: generated.info.profile!.schemaVersion } });
        }
        semantic = [...best.values()];
      }
    }
    semantic = semantic.sort((a, b) => b.score - a.score || a.document.id - b.document.id).slice(0, 200);
    if (candidateTruncated) warnings.push("语义候选达到 1000 条上限，请缩小 ASIN 或日期范围。");
    if (mode !== "keyword" && semantic.length === 0) {
      warnings.push(matchingCount === 0 ? "该范围没有模型/维度匹配的向量证据。" : "该范围没有正相关的语义候选。");
      if (mode === "hybrid") mode = "keyword";
    }
    const keyword = mode === "semantic" ? [] : this.store.searchReviewDocuments({ ...input, limit: 200 }, input.query).filter((row) => authorized(row.document));
    const merged = new Map<number, ReviewSearchHit>();
    keyword.forEach(({ document }, index) => merged.set(document.id, {
      document, score: 1 / (60 + index + 1), keywordRank: index + 1, semanticRank: null,
    }));
    semantic.forEach(({ document, matchedChunk }, index) => {
      const previous = merged.get(document.id);
      merged.set(document.id, { document, score: (previous?.score ?? 0) + 1 / (60 + index + 1), keywordRank: previous?.keywordRank ?? null, semanticRank: index + 1,
        ...(matchedChunk ? { matchedChunk } : {}) });
    });
    let hits = [...merged.values()].sort((a, b) => b.score - a.score || a.document.id - b.document.id);
    if (this.reranker && hits.length > 0) {
      const ranking = await this.reranker(input.query, hits.slice(0, 100).map((hit) => hit.document));
      const allowed = new Map(hits.slice(0, 100).map((hit) => [hit.document.id, hit]));
      if (new Set(ranking.map((item) => item.id)).size !== ranking.length
        || ranking.some((item) => !allowed.has(item.id) || !Number.isFinite(item.score))) {
        throw new Error("Reranker returned invalid or out-of-scope document IDs");
      }
      const reranked = new Set(ranking.map((item) => item.id));
      hits = [
        ...ranking.sort((a, b) => b.score - a.score || a.id - b.id).map((item) => ({ ...allowed.get(item.id)!, score: item.score })),
        ...hits.filter((hit) => !reranked.has(hit.document.id)),
      ];
    }
    return { hits: hits.slice(0, limit), mode, warnings, candidateTruncated, ...(embeddingInfo ? { embedding: embeddingInfo } : {}) };
  }
}

export function cosine(left: number[], right: number[]): number | null {
  if (left.length === 0 || left.length !== right.length) return null;
  let dot = 0;
  let a = 0;
  let b = 0;
  for (let index = 0; index < left.length; index += 1) {
    const x = left[index]!;
    const y = right[index]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    dot += x * y; a += x * x; b += y * y;
  }
  const score = dot / Math.sqrt(a * b);
  return a > 0 && b > 0 && Number.isFinite(score) ? score : null;
}
