import type {
  AgentToolEnvelope,
  AgentEvidenceRecord,
  CompetitorReviewDocument,
  ReviewInsightResult,
  ReviewIssueInsight,
} from "@amazon-monitor/shared";
import { assessIndexFreshness, reviewBusinessCoverage } from "./data-coverage-service.js";

function toReviewDocumentEvidenceRecord(row: CompetitorReviewDocument): AgentEvidenceRecord {
  return {
    reference: {
      kind: "review_document",
      id: ["ev1", "review_document", row.id, row.marketplace, row.reviewedAt, row.asin, row.contentHash].map((part) => encodeURIComponent(String(part))).join(":"),
      label: `${row.sourceType === "synthetic" ? "[合成数据] " : ""}${row.asin} ${row.documentType} ${row.externalId}`,
      observedAt: row.importedAt,
    },
    recordType: "review_document" as const,
    recordId: String(row.id),
    marketplace: row.marketplace,
    asin: row.asin,
    categoryId: null,
    categoryName: null,
    keywordId: null,
    date: row.reviewedAt,
    currency: null,
    values: Object.fromEntries(row.rating === null ? [] : [["rating", row.rating]]),
    review: {
      title: row.title,
      content: row.content,
      documentType: row.documentType,
      reviewedAt: row.reviewedAt,
      sourceType: row.sourceType,
      sourceReference: row.sourceReference,
    },
  };
}

export function buildReviewEvidenceEnvelope(documents: CompetitorReviewDocument[], data: unknown, warnings: string[] = [], maxAgeHours = 24,
  scope: { from?: string; to?: string } = {}): AgentToolEnvelope {
  const checkedAt = new Date().toISOString();
  const newest = documents.map((row) => row.importedAt).sort().at(-1) ?? null;
  const indexFreshness = assessIndexFreshness(newest, checkedAt, maxAgeHours);
  const stale = indexFreshness.status !== "fresh";
  const evidenceRecords = documents.map<AgentEvidenceRecord>(toReviewDocumentEvidenceRecord);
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

export function buildReviewInsightEnvelope(
  result: ReviewInsightResult,
  documents: CompetitorReviewDocument[],
  maxAgeHours = 24,
): AgentToolEnvelope {
  const checkedAt = new Date().toISOString();
  const importedDates = [
    result.periods.current.review.latestImportedAt,
    result.periods.current.qa.latestImportedAt,
    result.periods.previous.review.latestImportedAt,
    result.periods.previous.qa.latestImportedAt,
    ...documents.map((row) => row.importedAt),
  ].filter((item): item is string => Boolean(item)).sort();
  const newest = importedDates.at(-1) ?? null;
  const indexFreshness = assessIndexFreshness(newest, checkedAt, maxAgeHours);
  const stale = indexFreshness.status !== "fresh";
  const asin = result.sourceScope.asins.length === 1 ? result.sourceScope.asins[0]! : null;
  const asinKey = asin ?? result.sourceScope.asins.join(",");

  const toVocRecord = (item: ReviewIssueInsight, documentType: "review" | "qa"): AgentEvidenceRecord => {
    const id = [
      "ev1",
      "review_voc_insight",
      documentType,
      item.issueCode,
      result.sourceScope.marketplace,
      result.periods.current.from,
      result.periods.current.to,
      asinKey,
    ].map((part) => encodeURIComponent(String(part))).join(":");
    return {
      reference: {
        kind: "review_voc_insight",
        id,
        label: `${result.sourceType === "synthetic" ? "[合成数据] " : ""}${asinKey} ${documentType === "qa" ? "QA" : "Review"} VOC ${item.issueCode} (${item.current.matchedDocumentCount}/${item.current.eligibleDocumentCount})`,
        observedAt: newest,
      },
      recordType: "review_voc_insight",
      recordId: `${documentType}:${item.issueCode}:${result.periods.current.from}:${result.periods.current.to}`,
      marketplace: result.sourceScope.marketplace,
      asin,
      categoryId: null,
      categoryName: null,
      keywordId: null,
      date: result.periods.current.to,
      currency: null,
      values: {
        matchedDocumentCount: item.current.matchedDocumentCount,
        eligibleDocumentCount: item.current.eligibleDocumentCount,
        previousMatchedDocumentCount: item.previous.matchedDocumentCount,
        previousEligibleDocumentCount: item.previous.eligibleDocumentCount,
        ...(item.current.sampleShare !== null ? { sampleSharePct: Number((item.current.sampleShare * 100).toFixed(2)) } : {}),
        ...(item.previous.sampleShare !== null ? { previousSampleSharePct: Number((item.previous.sampleShare * 100).toFixed(2)) } : {}),
      },
      vocInsight: {
        issueCode: item.issueCode,
        documentType,
        periodFrom: result.periods.current.from,
        periodTo: result.periods.current.to,
        comparisonFrom: result.periods.previous.from,
        comparisonTo: result.periods.previous.to,
        sourceType: result.sourceType,
        trend: item.trend,
        taxonomyVersion: result.taxonomyVersion,
      },
    };
  };

  const activeReviewIssues = result.issues.filter(
    (item) => item.current.matchedDocumentCount > 0 || item.previous.matchedDocumentCount > 0,
  );
  const activeQaIssues = result.qaIssues.filter(
    (item) => item.current.matchedDocumentCount > 0 || item.previous.matchedDocumentCount > 0,
  );
  const vocRecords: AgentEvidenceRecord[] = [
    ...activeReviewIssues.map((item) => toVocRecord(item, "review")),
    ...activeQaIssues.map((item) => toVocRecord(item, "qa")),
  ];
  if (vocRecords.length === 0 && result.periods.current.review.eligibleDocumentCount > 0) {
    const fallbackIssue = result.issues.find((item) => item.issueCode === "other") ?? result.issues[0];
    if (fallbackIssue) vocRecords.push(toVocRecord(fallbackIssue, "review"));
  }
  const uniqueDocuments = [...new Map(documents.map((doc) => [doc.id, doc])).values()];
  const docRecords = uniqueDocuments.map(toReviewDocumentEvidenceRecord);
  const evidenceRecords = [...vocRecords, ...docRecords];
  const sourceWarnings = result.sourceType === "synthetic" || uniqueDocuments.some((row) => row.sourceType === "synthetic")
    ? ["合成数据，仅用于开发验收，不能作为真实竞品结论或执行依据。"]
    : [];

  return {
    data: result,
    evidenceRecords,
    evidenceRefs: evidenceRecords.map((row) => row.reference),
    dataGaps: result.dataGaps,
    indexFreshness,
    businessCoverage: reviewBusinessCoverage(uniqueDocuments, result.periods.current.from, result.periods.current.to),
    warnings: sourceWarnings,
    freshness: {
      status: !newest ? "missing" : stale ? "stale" : "fresh",
      checkedAt,
      maxAgeHours,
      oldestEvidenceAt: importedDates[0] ?? null,
      staleSources: stale ? ["review_document_import"] : [],
      dataGaps: result.dataGaps,
      warnings: sourceWarnings,
    },
  };
}
