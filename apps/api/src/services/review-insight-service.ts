import { z } from "zod";
import { normalizeAmazonMarketplaceHost, REVIEW_ISSUE_TAXONOMY_VERSION, reviewIssueCodes,
  type AnalyzeReviewIssuesInput, type CompetitorReviewDocument, type ReviewInsightPeriod, type ReviewInsightSample,
  type ReviewIssueAnnotationSummary, type ReviewIssueCode, type ReviewIssueInsight, type ReviewIssuePeriodCount,
  type ReviewInsightResult, type ReviewInsightWindow } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { reviewLabelPriority } from "../store/review-issue-store.js";
import { reviewDateSchema } from "./review-document-import.js";
import { labelReviewIssuesByRules, parseModelIssueLabels, type ReviewIssueModelLabeler } from "./review-issue-labeler.js";

const dayMs = 86_400_000;
export const MAX_REVIEW_INSIGHT_DOCUMENTS_PER_PERIOD = 1000;
const windowSchema = z.object({ from: reviewDateSchema, to: reviewDateSchema }).strict()
  .refine((value) => value.from <= value.to && (Date.parse(value.to) - Date.parse(value.from)) / dayMs < 366, "Window must be ordered and at most 366 days");
export const analyzeReviewIssuesSchema = z.object({
  marketplace: z.string().trim().min(2).max(100).transform((value) => normalizeAmazonMarketplaceHost(value).replace(/^www\./u, "")),
  asins: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9]{10}$/u)).min(1).max(10),
  sourceType: z.enum(["synthetic", "authorized_import"]).default("authorized_import"),
  from: reviewDateSchema, to: reviewDateSchema,
  maxRating: z.number().finite().min(1).max(5).optional(),
  comparison: windowSchema.optional(),
}).strict().refine((value) => windowSchema.safeParse({ from: value.from, to: value.to }).success, "Invalid current window")
  .refine((value) => !value.comparison || value.comparison.to < value.from, "Comparison window must precede and not overlap the current window");

type InsightStore = Pick<Store, "listReviewDocuments" | "getReviewDocument" | "saveReviewIssueAnnotations" | "listReviewIssueAnnotations">;
interface LabeledDocument { document: CompetitorReviewDocument; annotations: ReviewIssueAnnotationSummary[] }
interface SampleData { sample: ReviewInsightSample; clusters: LabeledDocument[][] }

function previousWindow(window: ReviewInsightWindow): ReviewInsightWindow {
  const length = Date.parse(window.to) - Date.parse(window.from) + dayMs;
  return { from: new Date(Date.parse(window.from) - length).toISOString().slice(0, 10),
    to: new Date(Date.parse(window.from) - dayMs).toISOString().slice(0, 10) };
}

function sampleDocuments(rows: LabeledDocument[], kind: "review" | "qa", maxRating?: number): SampleData {
  const candidates = rows.filter((row) => row.document.documentType === kind);
  const authorized = candidates.filter((row) => row.document.sourceType === "synthetic" || Boolean(row.document.authorizationReference?.trim()));
  const eligible = authorized.filter((row) => kind === "qa" || maxRating === undefined || row.document.rating !== null && row.document.rating <= maxRating);
  const clusters = new Map<string, LabeledDocument[]>();
  for (const row of eligible) {
    const doc = row.document;
    const key = JSON.stringify([doc.marketplace, doc.asin, doc.documentType, doc.sourceType, doc.sourceReference, doc.contentHash]);
    const cluster = clusters.get(key) ?? []; cluster.push(row); clusters.set(key, cluster);
  }
  const representatives = [...clusters.values()].map((cluster) => cluster[0]!.document);
  const dates = representatives.map((row) => row.reviewedAt).sort();
  const sources = new Map<string, ReviewInsightSample["sources"][number]>();
  for (const doc of representatives) {
    const key = JSON.stringify([doc.sourceReference, doc.authorizationReference]);
    const source = sources.get(key) ?? { sourceReference: doc.sourceReference, authorizationReference: doc.authorizationReference, documentCount: 0 };
    source.documentCount += 1; sources.set(key, source);
  }
  return { clusters: [...clusters.values()], sample: {
    documentType: kind, scannedDocumentCount: candidates.length, eligibleDocumentCount: clusters.size,
    duplicateDocumentCount: eligible.length - clusters.size, excludedUnauthorizedCount: candidates.length - authorized.length,
    excludedRatingCount: authorized.length - eligible.length, firstReviewedAt: dates[0] ?? null, lastReviewedAt: dates.at(-1) ?? null,
    latestImportedAt: representatives.map((row) => row.importedAt).sort().at(-1) ?? null, daysWithDocuments: new Set(dates).size,
    sources: [...sources.values()], coverageStatus: clusters.size ? "partial" : "unknown", completeness: "unknown",
  } };
}

function issueCount(data: SampleData, code: ReviewIssueCode, qa: boolean): ReviewIssuePeriodCount {
  const matches = data.clusters.flatMap((cluster) => {
    const labels = cluster.flatMap((row) => row.annotations.filter((annotation) => annotation.issueCode === code).map((annotation) => ({ ...row, annotation })))
      .sort((left, right) => reviewLabelPriority[right.annotation.labelingMethod] - reviewLabelPriority[left.annotation.labelingMethod] || right.annotation.id - left.annotation.id);
    const selected = labels[0];
    return selected && (qa || selected.annotation.polarity === "complaint") ? [selected] : [];
  });
  return { matchedDocumentCount: matches.length, eligibleDocumentCount: data.sample.eligibleDocumentCount,
    sampleShare: data.sample.eligibleDocumentCount ? matches.length / data.sample.eligibleDocumentCount : null,
    evidenceTruncated: matches.length > 5,
    evidence: matches.slice(0, 5).map(({ document, annotation }) => ({ annotationId: annotation.id, documentId: document.id,
      documentContentHash: annotation.documentContentHash, quote: annotation.evidenceQuote, reviewedAt: document.reviewedAt,
      sourceType: document.sourceType, sourceReference: document.sourceReference, labelingMethod: annotation.labelingMethod })),
  };
}

export class ReviewInsightService {
  constructor(private readonly store: InsightStore, private readonly modelLabeler?: ReviewIssueModelLabeler) {}

  async analyze(input: AnalyzeReviewIssuesInput): Promise<ReviewInsightResult> {
    const { orgId, ...body } = input;
    const parsed = analyzeReviewIssuesSchema.parse(body);
    const scope = { ...parsed, orgId, comparison: parsed.comparison ?? previousWindow(parsed) };
    let fallbackDocumentCount = 0;
    let modelDocumentCount = 0;
    let ruleDocumentCount = 0;
    const analyzePeriod = async (window: ReviewInsightWindow) => {
      const filter = { orgId, marketplace: scope.marketplace, asins: scope.asins, sourceType: scope.sourceType, from: window.from, to: window.to };
      const documents = this.store.listReviewDocuments({ ...filter, limit: MAX_REVIEW_INSIGHT_DOCUMENTS_PER_PERIOD });
      const truncated = this.store.listReviewDocuments({ ...filter, limit: 1, offset: MAX_REVIEW_INSIGHT_DOCUMENTS_PER_PERIOD }).length > 0;
      const rows: LabeledDocument[] = [];
      for (const document of documents) {
        const eligible = document.sourceType === "synthetic" || Boolean(document.authorizationReference?.trim());
        const rated = document.documentType === "qa" || scope.maxRating === undefined || document.rating !== null && document.rating <= scope.maxRating;
        if (eligible && rated) {
          let labels = labelReviewIssuesByRules(document);
          let method: "rule" | "model" = "rule";
          if (this.modelLabeler) {
            const controller = new AbortController();
            let timeout: ReturnType<typeof setTimeout> | undefined;
            try {
              const output = await Promise.race([this.modelLabeler.label(document, controller.signal), new Promise<never>((_resolve, reject) => {
                timeout = setTimeout(() => { controller.abort(); reject(new Error("Review labeling timed out")); }, 10_000);
              })]);
              labels = parseModelIssueLabels(output, document); method = "model";
            } catch { fallbackDocumentCount += 1; }
            finally { if (timeout) clearTimeout(timeout); }
          }
          if (method === "model") modelDocumentCount += 1;
          else ruleDocumentCount += 1;
          this.store.saveReviewIssueAnnotations({ orgId, documentId: document.id, documentContentHash: document.contentHash,
            taxonomyVersion: REVIEW_ISSUE_TAXONOMY_VERSION, labels, labelingMethod: method,
            modelId: method === "model" ? this.modelLabeler!.modelId : null, reviewedBy: null });
        }
        rows.push({ document, annotations: [] });
      }
      return { window, rows, truncated };
    };
    const currentData = await analyzePeriod(scope);
    const previousData = await analyzePeriod(scope.comparison);
    // A concurrent reimport must not silently turn a stale annotation into a zero-match or mixed-version report.
    for (const row of [...currentData.rows, ...previousData.rows]) {
      const document = row.document;
      const latest = this.store.getReviewDocument(document.id, orgId);
      if (!latest || latest.contentHash !== document.contentHash || latest.sourceReference !== document.sourceReference
        || latest.authorizationReference !== document.authorizationReference) {
        throw Object.assign(new Error("Review content changed during analysis; run the analysis again"), { statusCode: 409 });
      }
      row.annotations = this.store.listReviewIssueAnnotations({ orgId, documentId: document.id, taxonomyVersion: REVIEW_ISSUE_TAXONOMY_VERSION, limit: 1000 });
    }
    const summarize = (data: Awaited<ReturnType<typeof analyzePeriod>>) => {
      const review = sampleDocuments(data.rows, "review", scope.maxRating);
      const qa = sampleDocuments(data.rows, "qa");
      const period: ReviewInsightPeriod = { from: data.window.from, to: data.window.to, scannedDocumentCount: data.rows.length,
        candidateTruncated: data.truncated, review: review.sample, qa: qa.sample };
      return { review, qa, period };
    };
    const current = summarize(currentData);
    const previous = summarize(previousData);
    const insights = (qa: boolean): ReviewIssueInsight[] => reviewIssueCodes.map((issueCode) => ({
      issueCode, current: issueCount(qa ? current.qa : current.review, issueCode, qa),
      previous: issueCount(qa ? previous.qa : previous.review, issueCode, qa), trend: "unknown",
      trendReason: "两个区间仅代表已导入样本，缺少完整来源与时间覆盖证明，不能推断整体投诉涨跌。",
      coverageStatus: (qa ? current.qa : current.review).sample.eligibleDocumentCount ? "partial" : "unknown",
    }));
    const totalEligible = current.review.sample.eligibleDocumentCount + current.qa.sample.eligibleDocumentCount;
    const dataGaps = [
      "规则标签是关键词基线，可能漏掉同义表达、讽刺或复杂否定；未命中标签不表示产品没有该问题。",
      "占比仅为当前已导入且合格的独立原文样本内占比；Review 投诉与 QA 问题提及分开统计，不代表 Amazon 全量投诉率。",
      "使用评论发表日期选窗；今天导入的历史评论不会成为近期新增投诉。没有完整采样覆盖证明，趋势为 unknown。",
      "按组织、站点、ASIN、文档类型、来源和内容 hash 去重；同文同类多次命中计一次，重复原文中的人审优先，之后按最新标注取值。",
      "问题标签不证明产品缺陷或因果；本轮不生成因果解释或经营执行建议。",
    ];
    if (scope.sourceType === "synthetic") dataGaps.push("SYNTHETIC：仅为合成开发材料，不能作为真实业务结论或行动依据。");
    if (scope.sourceType === "authorized_import") dataGaps.push("授权依据仅为导入记录，未独立核实外部数据权利。");
    if (!totalEligible) dataGaps.push("当前窗口没有合格评论/QA 原文，证据不足；空样本不能解释为零投诉。");
    if (current.period.candidateTruncated || previous.period.candidateTruncated) dataGaps.push("样本已截断：每期优先选择最新发表的最多 1000 条原文，属于非随机样本；分母仅包含本次处理的合格样本，不代表所有已导入材料。");
    if (fallbackDocumentCount) dataGaps.push(`模型标注有 ${fallbackDocumentCount} 条失败或未通过 schema/原文校验，已明确回退规则基线。`);
    return { sourceScope: scope, generatedAt: new Date().toISOString(), taxonomyVersion: REVIEW_ISSUE_TAXONOMY_VERSION,
      sourceType: scope.sourceType, analysisStatus: totalEligible ? "partial" : "insufficient_evidence",
      labeling: { method: modelDocumentCount ? ruleDocumentCount ? "mixed" : "model" : "rule", modelId: this.modelLabeler?.modelId ?? null,
        modelStatus: !this.modelLabeler ? "not_configured" : fallbackDocumentCount ? "fallback" : modelDocumentCount ? "used" : "not_used",
        modelDocumentCount, ruleDocumentCount, fallbackDocumentCount },
      periods: { current: current.period, previous: previous.period }, issues: insights(false), qaIssues: insights(true), dataGaps, hypotheses: [] };
  }
}
