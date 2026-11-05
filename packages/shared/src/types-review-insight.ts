import type { CompetitorReviewDocument, ReviewDocumentKind, ReviewDocumentSource } from "./types-review-documents.js";

export const REVIEW_ISSUE_TAXONOMY_VERSION = "review-voc-v1";
export const reviewIssueCodes = ["water_leak", "noise", "ice_quality", "cleaning", "durability", "shipping", "setup", "other"] as const;
export type ReviewIssueCode = typeof reviewIssueCodes[number];
export type ReviewIssuePolarity = "complaint" | "praise" | "neutral" | "unclear";
export type ReviewLabelingMethod = "rule" | "model" | "human";
export interface ReviewIssueLabel {
  issueCode: ReviewIssueCode;
  polarity: ReviewIssuePolarity;
  evidenceQuote: string;
  confidence: number | null;
}
export interface ReviewIssueAnnotationSummary extends ReviewIssueLabel {
  id: number;
  orgId: number;
  documentId: number;
  documentContentHash: string;
  taxonomyVersion: string;
  revision: number;
  labelingMethod: ReviewLabelingMethod;
  modelId: string | null;
  reviewedBy: number | null;
  createdAt: string;
}
export interface ReviewIssueAnnotation extends ReviewIssueAnnotationSummary {
  archivedDocument: Omit<CompetitorReviewDocument, "embedding">;
}
export interface SaveReviewIssueAnnotationsInput {
  orgId: number;
  documentId: number;
  documentContentHash: string;
  taxonomyVersion: string;
  labels: ReviewIssueLabel[];
  labelingMethod: ReviewLabelingMethod;
  modelId: string | null;
  reviewedBy: number | null;
}
export interface ReviewIssueAnnotationFilter {
  orgId: number;
  documentId: number;
  taxonomyVersion?: string;
  includeHistory?: boolean;
  limit?: number;
  offset?: number;
}
export interface ReviewInsightWindow { from: string; to: string }
export interface AnalyzeReviewIssuesInput extends ReviewInsightWindow {
  orgId: number;
  marketplace: string;
  asins: string[];
  sourceType: ReviewDocumentSource;
  maxRating?: number;
  comparison?: ReviewInsightWindow;
}
export interface ReviewInsightSample {
  documentType: ReviewDocumentKind;
  scannedDocumentCount: number;
  eligibleDocumentCount: number;
  duplicateDocumentCount: number;
  excludedUnauthorizedCount: number;
  excludedRatingCount: number;
  firstReviewedAt: string | null;
  lastReviewedAt: string | null;
  latestImportedAt: string | null;
  daysWithDocuments: number;
  sources: Array<{ sourceReference: string; authorizationReference: string | null; documentCount: number }>;
  coverageStatus: "partial" | "unknown";
  completeness: "unknown";
}
export interface ReviewInsightPeriod extends ReviewInsightWindow {
  scannedDocumentCount: number;
  candidateTruncated: boolean;
  review: ReviewInsightSample;
  qa: ReviewInsightSample;
}
export interface ReviewIssueEvidence {
  annotationId: number;
  documentId: number;
  documentContentHash: string;
  quote: string;
  reviewedAt: string;
  sourceType: ReviewDocumentSource;
  sourceReference: string;
  labelingMethod: ReviewLabelingMethod;
}
export interface ReviewIssuePeriodCount {
  matchedDocumentCount: number;
  eligibleDocumentCount: number;
  sampleShare: number | null;
  evidence: ReviewIssueEvidence[];
  evidenceTruncated: boolean;
}
export interface ReviewIssueInsight {
  issueCode: ReviewIssueCode;
  current: ReviewIssuePeriodCount;
  previous: ReviewIssuePeriodCount;
  trend: "up" | "down" | "flat" | "unknown";
  trendReason: string;
  coverageStatus: "partial" | "unknown";
}
export interface ReviewInsightResult {
  sourceScope: AnalyzeReviewIssuesInput & { comparison: ReviewInsightWindow };
  generatedAt: string;
  taxonomyVersion: string;
  sourceType: ReviewDocumentSource;
  analysisStatus: "complete" | "partial" | "insufficient_evidence";
  labeling: { method: "rule" | "model" | "mixed"; modelId: string | null; modelStatus: "not_configured" | "not_used" | "used" | "fallback";
    modelDocumentCount: number; ruleDocumentCount: number; fallbackDocumentCount: number };
  periods: { current: ReviewInsightPeriod; previous: ReviewInsightPeriod };
  issues: ReviewIssueInsight[];
  qaIssues: ReviewIssueInsight[];
  dataGaps: string[];
  hypotheses: string[];
}
