import type { ReviewEmbeddingSearchInfo, ReviewMatchedChunk } from "./types-review-embedding.js";

export type ReviewDocumentSource = "synthetic" | "authorized_import";
export type ReviewDocumentKind = "review" | "qa";
export interface ReviewEmbedding {
  model: string;
  vector: number[];
}
export interface CompetitorReviewDocument {
  id: number;
  orgId: number;
  marketplace: string;
  asin: string;
  documentType: ReviewDocumentKind;
  externalId: string;
  rating: number | null;
  reviewedAt: string;
  title: string;
  content: string;
  sourceType: ReviewDocumentSource;
  sourceReference: string;
  authorizationReference: string | null;
  importedAt: string;
  contentHash: string;
  embedding: ReviewEmbedding | null;
}
export interface ReviewDocumentInput extends Omit<CompetitorReviewDocument, "id" | "orgId" | "importedAt" | "contentHash"> {}
export interface ReviewDocumentFilter {
  orgId: number;
  marketplace?: string;
  asins?: string[];
  sourceType?: ReviewDocumentSource;
  documentType?: ReviewDocumentKind;
  from?: string;
  to?: string;
  maxRating?: number;
  limit?: number;
  offset?: number;
}
export interface ReviewSearchInput extends Omit<ReviewDocumentFilter, "offset"> {
  marketplace: string;
  asins: string[];
  sourceType: ReviewDocumentSource;
  query: string;
  mode?: "keyword" | "semantic" | "hybrid";
  queryEmbedding?: ReviewEmbedding;
}
export interface ReviewSearchHit {
  document: CompetitorReviewDocument;
  score: number;
  keywordRank: number | null;
  semanticRank: number | null;
  matchedChunk?: ReviewMatchedChunk;
}
export interface ReviewSearchResult {
  hits: ReviewSearchHit[];
  mode: "keyword" | "semantic" | "hybrid";
  warnings: string[];
  candidateTruncated: boolean;
  embedding?: ReviewEmbeddingSearchInfo;
}
export interface ReviewTextEvidence {
  title: string;
  content: string;
  documentType: ReviewDocumentKind;
  reviewedAt: string;
  sourceType: ReviewDocumentSource;
  sourceReference: string;
}
