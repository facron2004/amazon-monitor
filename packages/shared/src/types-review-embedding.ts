import type { ReviewDocumentFilter, ReviewDocumentSource } from "./types-review-documents.js";

export const REVIEW_EMBEDDING_SCHEMA_VERSION = "review-chunks-v1";
export interface ReviewEmbeddingProfile {
  providerId: string;
  model: string;
  dimension: number;
  schemaVersion: string;
}
export interface ReviewEmbeddingCacheKey extends Omit<ReviewEmbeddingProfile, "schemaVersion"> {
  orgId: number;
  sourceType: ReviewDocumentSource;
  inputHash: string;
}
export interface ReviewEmbeddingCacheClaim {
  id: number;
  state: "ready" | "claimed" | "busy";
  vector: number[] | null;
}
export interface ReviewEmbeddingChunkInput {
  chunkIndex: number;
  startOffset: number;
  endOffset: number;
  inputHash: string;
  cacheId: number;
}
export interface ReviewEmbeddingCandidate extends ReviewEmbeddingChunkInput {
  id: number;
  indexId: number;
  documentId: number;
  documentContentHash: string;
  vector: number[];
}
export type ReviewEmbeddingIndexState = "missing" | "stale" | "processing" | "indexed" | "failed" | "blocked";
export interface ReviewEmbeddingIndexRow {
  documentId: number;
  documentContentHash: string;
  marketplace: string;
  asin: string;
  documentType: "review" | "qa";
  reviewedAt: string;
  sourceType: ReviewDocumentSource;
  state: ReviewEmbeddingIndexState;
  chunkCount: number;
  errorCode: string | null;
  updatedAt: string | null;
}
export interface ReviewEmbeddingCall {
  id: string;
  orgId: number;
  sourceType: ReviewDocumentSource;
  providerId: string;
  model: string;
  dimension: number;
  purpose: "document" | "query";
  inputCount: number;
  attempt: number;
  status: "started" | "succeeded" | "failed";
  inputTokens: number | null;
  totalTokens: number | null;
  usdPerMillionInputTokens: number | null;
  estimatedCostUsd: number | null;
  errorCode: string | null;
  startedAt: string;
  completedAt: string | null;
}
export interface ReviewEmbeddingIndexStatus {
  available: boolean;
  unavailableReason: "disabled" | "invalid_configuration" | null;
  profile: ReviewEmbeddingProfile | null;
  sourceType: ReviewDocumentSource;
  totals: Record<ReviewEmbeddingIndexState, number> | null;
  totalDocuments: number | null;
  documents: ReviewEmbeddingIndexRow[];
  recentCalls: ReviewEmbeddingCall[];
  recentCallsScope: "organization_source_profile";
  limit: number;
  offset: number;
}
export interface ReviewIndexScope extends Omit<ReviewDocumentFilter, "orgId" | "marketplace" | "asins" | "sourceType"> {
  orgId: number;
  marketplace: string;
  asins: string[];
  sourceType: ReviewDocumentSource;
}
export interface ReviewIndexReceipt {
  accepted: true;
  sourceType: ReviewDocumentSource;
  profile: ReviewEmbeddingProfile;
  documentCount: number;
}
export interface ReviewEmbeddingSearchInfo {
  origin: "provided" | "generated" | "cache" | "unavailable";
  profile: ReviewEmbeddingProfile | null;
  fallbackReason: string | null;
  callIds: string[];
}
export interface ReviewMatchedChunk {
  id: number;
  indexId: number;
  chunkIndex: number;
  startOffset: number;
  endOffset: number;
  text: string;
  offsetBasis: "title_newline_content_utf16";
  schemaVersion: string;
}
