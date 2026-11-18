import type { WorkflowDefinition, WorkflowNodeResult } from "@amazon-monitor/agent";
import { buildReviewEvidenceEnvelope, buildReviewInsightEnvelope } from "../services/review-evidence-envelope.js";
import { ReviewInsightService } from "../services/review-insight-service.js";
import { ReviewRetrievalService } from "../services/review-retrieval-service.js";
import { reviewSearchSchema } from "../services/review-document-import.js";
import type { JsonValue } from "./types.js";
import type { Store } from "../store.js";

/** Reuses the existing approval/review template, replacing its placeholder evidence/analysis. */
export async function prepareReviewWorkflow(store: Store, organizationId: number, template: WorkflowDefinition, input: JsonValue) {
  const parsed = reviewSearchSchema.safeParse(input);
  if (!parsed.success) throw Object.assign(new Error(parsed.error.message), { statusCode: 400 });
  const scope = parsed.data;
  const result = await new ReviewRetrievalService(store).search({ ...scope, orgId: organizationId });
  const documents = result.hits.map((hit) => hit.document);
  const envelope = buildReviewEvidenceEnvelope(documents, result, result.warnings, undefined, scope);
  const ready = envelope.freshness.status === "fresh";
  const defaultTo = documents.map((doc) => doc.reviewedAt).sort().at(-1) ?? new Date().toISOString().slice(0, 10);
  const to = scope.to ?? defaultTo;
  const defaultFrom = new Date(Date.parse(to) - 6 * 86_400_000).toISOString().slice(0, 10);
  const rawFrom = scope.from ?? defaultFrom;
  const from = rawFrom <= to ? rawFrom : to;
  const insights = ready
    ? await new ReviewInsightService(store).analyze({
        orgId: organizationId,
        marketplace: scope.marketplace,
        asins: scope.asins,
        sourceType: scope.sourceType,
        from,
        to,
        maxRating: scope.maxRating,
      })
    : null;
  const insightEnvelope = insights ? buildReviewInsightEnvelope(insights, documents) : null;
  const vocSummary = insights
    ? {
        analysisStatus: insights.analysisStatus,
        taxonomyVersion: insights.taxonomyVersion,
        periods: insights.periods,
        issues: insights.issues.filter((item) => item.current.matchedDocumentCount > 0 || item.previous.matchedDocumentCount > 0),
        qaIssues: insights.qaIssues.filter((item) => item.current.matchedDocumentCount > 0 || item.previous.matchedDocumentCount > 0),
        dataGaps: insights.dataGaps,
      }
    : null;
  const vocEvidenceRefs = insightEnvelope?.evidenceRefs
    .filter((reference) => reference.kind === "review_voc_insight")
    .map((reference) => ({ ...reference })) ?? [];
  const evidenceResult: WorkflowNodeResult = {
    ...(ready ? {} : { status: "waiting" as const, message: "缺少可用评论原文，请在评论工作台导入相同站点、ASIN 和来源的数据后恢复。" }),
    output: { kind: "REVIEW_EVIDENCE", sourceType: scope.sourceType, result, vocInsights: vocSummary,
      indexFreshness: envelope.indexFreshness!, businessCoverage: envelope.businessCoverage! },
    data: { reviewEvidence: result, reviewVocInsights: vocSummary, reviewSourceType: scope.sourceType },
    evidence: [...envelope.evidenceRefs.map((reference) => ({ ...reference })), ...vocEvidenceRefs],
  };
  const nodes = Array.isArray(template.nodes) ? template.nodes : Object.values(template.nodes);
  const definition: WorkflowDefinition = { ...template, nodes: nodes.flatMap((node) => {
    if (node.id === "data-validate") return [
      { ...node, handler: () => ({ valid: true }), next: "review-evidence" },
      { id: "review-evidence", type: "DATA_FETCH" as const, next: "agent-analysis", handler: () => evidenceResult },
    ];
    if (node.id === "agent-analysis") return [{ ...node, handler: () => ({ output: {
      kind: "REVIEW_EVIDENCE_RESEARCH", method: vocSummary ? "voc-and-retrieval" : "retrieval-only", sourceType: scope.sourceType,
      passages: result.hits.map((hit) => ({ documentId: hit.document.id, title: hit.document.title, content: hit.document.content,
        reviewedAt: hit.document.reviewedAt, sourceReference: hit.document.sourceReference })),
      vocInsights: vocSummary,
      limitations: "仅汇总已导入样本的原文检索与 VOC 标签分子/分母；趋势为 unknown 且不证明跨源因果，后续方案需要人工复核。",
    } }) }];
    if (node.id === "action-proposal" && scope.sourceType === "synthetic") return [{ ...node, handler: () => ({ output: {
      kind: "SYNTHETIC_REVIEW_DEMO", sourceType: "synthetic", writesApplied: false, message: "开发演示完成，合成评论不生成真实行动提案。",
    } }) }];
    if (node.id === "memory-write" && scope.sourceType === "synthetic") return [{ ...node, handler: () => ({ output: { kind: "SYNTHETIC_REVIEW_DEMO", persisted: false } }) }];
    return [node];
  }) };
  return { definition, evidenceResult, ready };
}
