import type { AgentToolEnvelope, AgentEvidenceRecord, CompetitorReviewDocument } from "@amazon-monitor/shared";
import { assessIndexFreshness, reviewBusinessCoverage } from "./data-coverage-service.js";

export function buildReviewEvidenceEnvelope(documents: CompetitorReviewDocument[], data: unknown, warnings: string[] = [], maxAgeHours = 24,
  scope: { from?: string; to?: string } = {}): AgentToolEnvelope {
  const checkedAt = new Date().toISOString();
  const newest = documents.map((row) => row.importedAt).sort().at(-1) ?? null;
  const indexFreshness = assessIndexFreshness(newest, checkedAt, maxAgeHours);
  const stale = indexFreshness.status !== "fresh";
  const evidenceRecords = documents.map<AgentEvidenceRecord>((row) => ({
    reference: {
      kind: "review_document", id: ["ev1", "review_document", row.id, row.marketplace, row.reviewedAt, row.asin, row.contentHash].map((part) => encodeURIComponent(String(part))).join(":"),
      label: `${row.sourceType === "synthetic" ? "[合成数据] " : ""}${row.asin} ${row.documentType} ${row.externalId}`, observedAt: row.importedAt,
    },
    recordType: "review_document" as const, recordId: String(row.id), marketplace: row.marketplace, asin: row.asin,
    categoryId: null, categoryName: null, keywordId: null, date: row.reviewedAt, currency: null,
    values: Object.fromEntries(row.rating === null ? [] : [["rating", row.rating]]),
    review: { title: row.title, content: row.content, documentType: row.documentType, reviewedAt: row.reviewedAt, sourceType: row.sourceType, sourceReference: row.sourceReference },
  }));
  const dataGaps = documents.length ? ["检索结果仅为已导入样本；导入新鲜度不代表评论发表时间覆盖，不能推断全量投诉率或趋势。"]
    : ["该范围没有匹配的已导入评论/QA 正文，请导入后重试；评论数量不代表评论主题或零投诉。"];
  const sourceWarnings = documents.some((row) => row.sourceType === "synthetic") ? ["合成数据，仅用于开发验收，不能作为真实竞品结论或执行依据。"] : [];
  return {
    data, evidenceRecords, evidenceRefs: evidenceRecords.map((row) => row.reference), dataGaps,
    indexFreshness, businessCoverage: reviewBusinessCoverage(documents, scope.from, scope.to),
    warnings: [...warnings, ...sourceWarnings],
    freshness: { status: !newest ? "missing" : stale ? "stale" : "fresh", checkedAt, maxAgeHours,
      oldestEvidenceAt: documents.map((row) => row.importedAt).sort()[0] ?? null,
      staleSources: stale ? ["review_document_import"] : [], dataGaps, warnings: [...warnings, ...sourceWarnings] },
  };
}
