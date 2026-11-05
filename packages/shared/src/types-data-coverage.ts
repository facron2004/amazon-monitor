import type { ReviewDocumentSource } from "./types-review-documents.js";

export type CoverageDataset = "keyword_snapshot" | "category_snapshot" | "review" | "qa";
export interface DataCoverageFilter {
  orgId: number;
  from: string;
  to: string;
  marketplace?: string;
  asins?: string[];
  categoryId?: number;
  reviewSourceType?: ReviewDocumentSource;
  limit?: number;
  offset?: number;
}
export interface DataCoverageCounts {
  dataset: CoverageDataset;
  totalRecordCount: number;
  recordCount: number;
  duplicateCount: number;
  priceRecordCount: number;
  bsrRecordCount: number;
  reviewCountRecordCount: number;
  authorizationMissingCount: number;
  firstBusinessDate: string | null;
  lastBusinessDate: string | null;
  latestImportedAt: string | null;
}
export interface DataCoverageGroup extends DataCoverageCounts {
  marketplace: string;
  asin: string;
  categoryId: number | null;
  categoryName: string | null;
  keywordId: number | null;
  dataSource: string;
  sourceType: ReviewDocumentSource | null;
  daysWithRecords: number;
  firstWindowDate: string | null;
  lastWindowDate: string | null;
}
export interface CollectionCoverage {
  taskType: string;
  marketplace: string;
  status: string;
  attemptCount: number;
  recordCount: number;
  failedRecordCount: number;
  retryCount: number;
  firstAttemptAt: string;
  lastAttemptAt: string;
  failureReason: "captcha" | "timeout" | "browser" | "empty_result" | "other" | null;
}
export interface QueueCoverage {
  taskType: string;
  status: string;
  jobCount: number;
  firstBusinessDate: string;
  lastBusinessDate: string;
  lastCompletedAt: string | null;
}
export interface DataCoverageSnapshot {
  groups: DataCoverageGroup[];
  totals: DataCoverageCounts[];
  totalGroups: number;
  collections: CollectionCoverage[];
  jobs: QueueCoverage[];
}
export interface IndexFreshness {
  status: "fresh" | "stale" | "unknown";
  latestImportedAt: string | null;
  ageHours: number | null;
  maxAgeHours: number;
}
export interface BusinessCoverage {
  from: string | null;
  to: string | null;
  firstBusinessDate: string | null;
  lastBusinessDate: string | null;
  recordCount: number;
  daysWithRecords: number;
  requestedDays: number | null;
  status: "partial" | "unknown";
  completeness: "unknown";
  trend: "unknown";
}
export interface DataCoverageReport extends Omit<DataCoverageSnapshot, "groups" | "totals"> {
  checkedAt: string;
  scope: DataCoverageFilter;
  collectionScope: "organization_marketplace_run_time";
  reviewReadiness: "BLOCKED" | "SYNTHETIC_ONLY" | "PARTIAL";
  totals: Array<DataCoverageCounts & { status: "available" | "unknown" | "blocked" }>;
  groups: Array<DataCoverageGroup & {
    indexFreshness: IndexFreshness;
    businessCoverage: BusinessCoverage;
    duplicateRatio: number | null;
  }>;
  dataGaps: string[];
}
