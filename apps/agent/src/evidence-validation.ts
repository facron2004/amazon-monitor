import type { AgentEvidenceRef, AgentFreshness, AgentRunOutput } from "@amazon-monitor/shared";

export type AgentEvidenceRegistry = Map<string, AgentEvidenceRef>;

export class UnsupportedAgentEvidenceReferenceError extends Error {
  constructor() {
    super("Agent output cited evidence that was not returned by a tool.");
    this.name = "UnsupportedAgentEvidenceReferenceError";
  }
}

export function buildEvidenceValidationFallback(freshness: AgentFreshness): AgentRunOutput {
  const warning = "结论引用未能匹配本次工具返回的数据，已移除未验证的结论和建议。";
  return {
    summary: "引用校验未通过：本次运行没有保留未验证的结论或建议。",
    conclusions: [],
    freshness: {
      ...freshness,
      dataGaps: [...new Set([...freshness.dataGaps, warning])],
      warnings: [...new Set([...freshness.warnings, warning])],
    },
    riskNotes: [warning],
    recommendedActions: [],
  };
}

export function addAgentEvidence(
  registry: AgentEvidenceRegistry,
  evidenceRefs: readonly AgentEvidenceRef[],
): void {
  for (const evidenceRef of evidenceRefs) {
    const key = evidenceKey(evidenceRef);
    if (!registry.has(key)) registry.set(key, evidenceRef);
  }
}

export function validateAgentRunEvidence(
  output: AgentRunOutput,
  registry: AgentEvidenceRegistry,
): AgentRunOutput {
  const conclusions = output.conclusions.map((conclusion) => ({
    ...conclusion,
    evidenceRefs: resolveEvidenceRefs(conclusion.evidenceRefs, registry),
    snapshotRefs: resolveEvidenceRefs(conclusion.snapshotRefs, registry),
  }));
  return { ...output, conclusions };
}

function resolveEvidenceRefs(
  evidenceRefs: readonly AgentEvidenceRef[],
  registry: AgentEvidenceRegistry,
): AgentEvidenceRef[] {
  return evidenceRefs.map((evidenceRef) => {
    const verified = registry.get(evidenceKey(evidenceRef));
    if (!verified) throw new UnsupportedAgentEvidenceReferenceError();
    return { ...verified };
  });
}

function evidenceKey(evidenceRef: Pick<AgentEvidenceRef, "kind" | "id">): string {
  return `${evidenceRef.kind}\u0000${evidenceRef.id}`;
}
