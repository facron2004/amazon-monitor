import type { WorkflowDefinition, WorkflowNodeResult } from "@amazon-monitor/agent";
import { buildReviewEvidenceEnvelope } from "../services/review-evidence-envelope.js";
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
  const envelope = buildReviewEvidenceEnvelope(result.hits.map((hit) => hit.document), result, result.warnings, undefined, scope);
  const ready = envelope.freshness.status === "fresh";
  const evidenceResult: WorkflowNodeResult = {
    ...(ready ? {} : { status: "waiting" as const, message: "缺少可用评论原文，请在评论工作台导入相同站点、ASIN 和来源的数据后恢复。" }),
    output: { kind: "REVIEW_EVIDENCE", sourceType: scope.sourceType, result,
      indexFreshness: envelope.indexFreshness!, businessCoverage: envelope.businessCoverage! },
    data: { reviewEvidence: result, reviewSourceType: scope.sourceType },
    evidence: envelope.evidenceRefs.map((reference) => ({ ...reference })),
  };
  const nodes = Array.isArray(template.nodes) ? template.nodes : Object.values(template.nodes);
  const definition: WorkflowDefinition = { ...template, nodes: nodes.flatMap((node) => {
    if (node.id === "data-validate") return [
      { ...node, handler: () => ({ valid: true }), next: "review-evidence" },
      { id: "review-evidence", type: "DATA_FETCH" as const, next: "agent-analysis", handler: () => evidenceResult },
    ];
    if (node.id === "agent-analysis") return [{ ...node, handler: () => ({ output: {
      kind: "REVIEW_EVIDENCE_RESEARCH", method: "retrieval-only", sourceType: scope.sourceType,
      passages: result.hits.map((hit) => ({ documentId: hit.document.id, title: hit.document.title, content: hit.document.content,
        reviewedAt: hit.document.reviewedAt, sourceReference: hit.document.sourceReference })),
      limitations: "仅整理检索原文；主题占比、趋势和因果尚未验证，后续方案需要人工复核。",
    } }) }];
    if (node.id === "action-proposal" && scope.sourceType === "synthetic") return [{ ...node, handler: () => ({ output: {
      kind: "SYNTHETIC_REVIEW_DEMO", sourceType: "synthetic", writesApplied: false, message: "开发演示完成，合成评论不生成真实行动提案。",
    } }) }];
    if (node.id === "memory-write" && scope.sourceType === "synthetic") return [{ ...node, handler: () => ({ output: { kind: "SYNTHETIC_REVIEW_DEMO", persisted: false } }) }];
    return [node];
  }) };
  return { definition, evidenceResult, ready };
}
