import type { ProductDataFreshness, ProductSyncStatus } from "./types-products.js";

export const reviewSentiments = ["positive", "neutral", "negative"] as const;
export type ReviewSentiment = (typeof reviewSentiments)[number];

export const reviewVocIssueTypes = ["negative_cluster", "low_rating", "topic_cluster", "data_gap"] as const;
export type ReviewVocIssueType = (typeof reviewVocIssueTypes)[number];

export const reviewVocPriorities = ["P0", "P1", "P2"] as const;
export type ReviewVocPriority = (typeof reviewVocPriorities)[number];

export const reviewVocLevels = ["healthy", "watch", "risk"] as const;
export type ReviewVocLevel = (typeof reviewVocLevels)[number];

export interface ProductReview extends ProductDataFreshness {
  id: number;
  productId: number;
  reviewDate: string;
  externalReviewId: string | null;
  rating: number;
  title: string;
  body: string;
  reviewerName: string | null;
  variant: string | null;
  verifiedPurchase: boolean;
  helpfulVotes: number | null;
  sentiment: ReviewSentiment;
  topics: string[];
  createdAt: string;
}

export interface UpsertProductReviewInput {
  productId: number;
  reviewDate: string;
  externalReviewId?: string | null;
  rating: number;
  title: string;
  body: string;
  reviewerName?: string | null;
  variant?: string | null;
  verifiedPurchase?: boolean;
  helpfulVotes?: number | null;
  sentiment?: ReviewSentiment | null;
  topics?: string[];
  dataSource?: string;
  lastSyncedAt?: string | null;
  syncStatus?: ProductSyncStatus;
  syncError?: string | null;
}

/**
 * A single review as extracted from an Amazon product-reviews page. Fields
 * are raw collection output — the pipeline decides which rows are storable.
 * `reviewDate` is null when the on-page date text could not be parsed into
 * an ISO date (multi-marketplace formats); such reviews are skipped rather
 * than stored with a fabricated date.
 */
export interface CollectedReview {
  externalReviewId: string | null;
  rating: number;
  title: string;
  body: string;
  reviewDate: string | null;
  reviewerName: string | null;
  variant: string | null;
  verifiedPurchase: boolean;
  helpfulVotes: number | null;
}

/**
 * Per-product review collection state — powers freshness skipping (风控：
 * 减少重复访问) and per-product blocked cooldowns. Written only by the
 * review collection pipeline.
 */
export interface ProductReviewSyncState {
  productId: number;
  orgId: number;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  nextDueAt: string | null;
  reviewCount: number;
  syncStatus: ProductSyncStatus;
  syncError: string | null;
  blockedCount: number;
  blockedUntil: string | null;
}

/** A competitor review captured from its product-reviews page (one row per review/day). */
export interface CompetitorReviewSample extends ProductDataFreshness {
  id: number;
  orgId: number;
  marketplace: string;
  asin: string;
  /** Collection date the sample belongs to. */
  snapshotDate: string;
  reviewDate: string;
  externalReviewId: string | null;
  rating: number;
  title: string;
  body: string;
  reviewerName: string | null;
  variant: string | null;
  verifiedPurchase: boolean;
  helpfulVotes: number | null;
  createdAt: string;
}

export interface UpsertCompetitorReviewSampleInput {
  orgId?: number;
  marketplace: string;
  asin: string;
  snapshotDate: string;
  reviewDate: string;
  externalReviewId?: string | null;
  rating: number;
  title: string;
  body: string;
  reviewerName?: string | null;
  variant?: string | null;
  verifiedPurchase?: boolean;
  helpfulVotes?: number | null;
  dataSource?: string;
  lastSyncedAt?: string | null;
  syncStatus?: ProductSyncStatus;
  syncError?: string | null;
}

/** Freshness / cooldown state for competitor review collection (keyed by ASIN). */
export interface CompetitorReviewSyncState {
  orgId: number;
  marketplace: string;
  asin: string;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  reviewCount: number;
  syncStatus: ProductSyncStatus;
  syncError: string | null;
  blockedUntil: string | null;
}

export interface UpsertCompetitorReviewSyncStateInput {
  orgId?: number;
  marketplace: string;
  asin: string;
  lastAttemptAt?: string | null;
  lastSuccessAt?: string | null;
  reviewCount?: number;
  syncStatus?: ProductSyncStatus;
  syncError?: string | null;
  blockedUntil?: string | null;
}

/**
 * Patch-style upsert for review sync state: `undefined` keeps the stored
 * value, an explicit value (including null) replaces it.
 */
export interface UpsertProductReviewSyncStateInput {
  productId: number;
  orgId?: number;
  lastAttemptAt?: string | null;
  lastSuccessAt?: string | null;
  nextDueAt?: string | null;
  reviewCount?: number;
  syncStatus?: ProductSyncStatus;
  syncError?: string | null;
  blockedCount?: number;
  blockedUntil?: string | null;
}

export interface ReviewVocTopic {
  topic: string;
  mentionCount: number;
  negativeCount: number;
  sampleReviewIds: number[];
}

export interface ReviewVocIssue {
  type: ReviewVocIssueType;
  priority: ReviewVocPriority;
  label: string;
  message: string;
  suggestion: string;
  evidence: string[];
}

export interface ReviewVocSummary {
  productId: number;
  orgId: number;
  sku: string;
  asin: string;
  marketplace: string;
  brand: string | null;
  productTitle: string;
  date: string | null;
  windowDays: number;
  reviewCount: number;
  negativeCount: number;
  neutralCount: number;
  positiveCount: number;
  averageRating: number | null;
  negativeRate: number;
  level: ReviewVocLevel;
  topTopics: ReviewVocTopic[];
  issues: ReviewVocIssue[];
  recentReviews: ProductReview[];
  freshness: ProductDataFreshness;
}

export interface ReviewVocListFilter {
  orgId?: number;
  productId?: number;
  date?: string;
  startDate?: string;
  endDate?: string;
  q?: string;
  limit?: number;
  offset?: number;
}
