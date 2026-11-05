import { z } from "zod";
import { normalizeAmazonMarketplaceHost, type BusinessCoverage, type CompetitorReviewDocument, type CoverageDataset,
  type DataCoverageFilter, type DataCoverageReport, type IndexFreshness } from "@amazon-monitor/shared";
import type { DataCoverageStore } from "../store/types.js";
import { reviewDateSchema } from "./review-document-import.js";

export const dataCoverageQuerySchema = z.object({
  from: reviewDateSchema,
  to: reviewDateSchema,
  marketplace: z.string().trim().min(2).max(100).transform((value) => normalizeAmazonMarketplaceHost(value).replace(/^www\./u, "")).optional(),
  asins: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9]{10}$/u)).min(1).max(10).optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  reviewSourceType: z.enum(["synthetic", "authorized_import"]).default("authorized_import"),
  limit: z.coerce.number().int().min(1).max(1000).default(50),
  offset: z.coerce.number().int().min(0).default(0),
}).strict().refine((value) => value.from <= value.to, "Date range must be ordered")
  .refine((value) => requestedDays(value.from, value.to) <= 366, "Date range must not exceed 366 days");

function requestedDays(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
}

export function assessIndexFreshness(latestImportedAt: string | null, checkedAt: string, maxAgeHours = 24): IndexFreshness {
  const age = latestImportedAt ? (Date.parse(checkedAt) - Date.parse(latestImportedAt)) / 3_600_000 : Number.NaN;
  const ageHours = Number.isFinite(age) && age >= 0 ? age : null;
  return { status: ageHours === null ? "unknown" : ageHours > maxAgeHours ? "stale" : "fresh", latestImportedAt, ageHours, maxAgeHours };
}

/** A set of retrieved passages cannot establish full review population or time-window coverage. */
export function reviewBusinessCoverage(documents: CompetitorReviewDocument[], from?: string, to?: string): BusinessCoverage {
  const dates = documents.map((row) => row.reviewedAt).sort();
  return {
    from: from ?? null, to: to ?? null, firstBusinessDate: dates[0] ?? null, lastBusinessDate: dates.at(-1) ?? null,
    recordCount: documents.length, daysWithRecords: new Set(dates).size,
    requestedDays: from && to ? requestedDays(from, to) : null,
    status: documents.length ? "partial" : "unknown", completeness: "unknown", trend: "unknown",
  };
}

export function buildDataCoverageReport(store: DataCoverageStore, filter: DataCoverageFilter, checkedAt = new Date().toISOString()): DataCoverageReport {
  const query = dataCoverageQuerySchema.parse({ from: filter.from, to: filter.to, marketplace: filter.marketplace, asins: filter.asins,
    categoryId: filter.categoryId, reviewSourceType: filter.reviewSourceType, limit: filter.limit, offset: filter.offset });
  const scope = { ...query, orgId: filter.orgId };
  const snapshot = store.getDataCoverageSnapshot(scope);
  const totals = (["keyword_snapshot", "category_snapshot", "review", "qa"] as CoverageDataset[]).map((dataset) => {
    const counts = snapshot.totals.find((row) => row.dataset === dataset) ?? {
      dataset, totalRecordCount: 0, recordCount: 0, duplicateCount: 0, priceRecordCount: 0, bsrRecordCount: 0,
      reviewCountRecordCount: 0, authorizationMissingCount: 0, firstBusinessDate: null, lastBusinessDate: null, latestImportedAt: null,
    };
    const review = dataset === "review" || dataset === "qa";
    return { ...counts, status: !counts.recordCount || counts.authorizationMissingCount
      ? review ? "blocked" as const : "unknown" as const : "available" as const };
  });
  const reviewTotals = totals.filter((row) => row.dataset === "review" || row.dataset === "qa");
  const hasReviews = reviewTotals.some((row) => row.recordCount > 0 && row.authorizationMissingCount === 0);
  const dataGaps = [
    "日期覆盖按原始快照日期或评论发表时间统计；索引更新时间不表示近期新增评论。",
    "评论与 QA 分开统计；记录仅代表当前已导入样本，缺少全量来源与完整时段证明，完整性和趋势为 unknown。",
    "授权依据仅为导入者记录，未独立核实；没有原文不能由 reviewCount 推断投诉主题或零投诉。",
    "缺少监控归属的历史快照不计入报告；价格和 BSR 采用原始快照，派生历史不重复计数。",
    "采集/队列汇总按组织、站点和 UTC 运行日期统计，不随 ASIN/类目过滤；导入失败历史和外部授权可用性未纳入采集日志。",
  ];
  if (!hasReviews) dataGaps.push("BLOCKED：所选业务窗口缺少可用的评论/QA 原文或授权依据；不能验收真实评论研究。未出现记录不表示投诉为零。");
  if (query.categoryId) dataGaps.push("评论/QA 未存储类目归属，类目过滤不会将其猜测归入某个类目；请用站点和 ASIN 单独查询原文覆盖。");
  if (query.reviewSourceType === "synthetic") dataGaps.push("SYNTHETIC：评论/QA 为合成开发材料，不代表真实业务结论，不生成真实行动。");
  if (snapshot.totalGroups > snapshot.groups.length) dataGaps.push("明细已分页；汇总覆盖全部匹配分组，请翻页查看更多记录。");
  return {
    ...snapshot, checkedAt, scope, collectionScope: "organization_marketplace_run_time",
    reviewReadiness: !hasReviews ? "BLOCKED" : query.reviewSourceType === "synthetic" ? "SYNTHETIC_ONLY" : "PARTIAL",
    totals, dataGaps,
    groups: snapshot.groups.map((row) => ({ ...row,
      indexFreshness: assessIndexFreshness(row.latestImportedAt, checkedAt),
      businessCoverage: { from: query.from, to: query.to, firstBusinessDate: row.firstWindowDate, lastBusinessDate: row.lastWindowDate,
        recordCount: row.recordCount, daysWithRecords: row.daysWithRecords, requestedDays: requestedDays(query.from, query.to),
        status: row.recordCount ? "partial" : "unknown", completeness: "unknown", trend: "unknown" },
      duplicateRatio: row.recordCount ? row.duplicateCount / row.recordCount : null,
    })),
  };
}
