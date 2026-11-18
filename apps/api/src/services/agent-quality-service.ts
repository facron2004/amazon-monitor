import type { ActionProposal, AgentRuntimeQuality } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { getAgentRunMetering, readAgentPages } from "./agent-metering-service.js";

export function buildAgentRuntimeQuality(store: Store, orgId: number, days: 7 | 30 | 90, now = new Date().toISOString()): AgentRuntimeQuality {
  const rangeStart = new Date(Date.parse(now) - days * 86_400_000).toISOString();
  const runs = readAgentPages((offset) => store.listAgentRuns({ orgId, from: rangeStart, to: now, limit: 1000, offset }));
  const runIds = new Set(runs.map((run) => run.id));
  const meters = runs.map((run) => getAgentRunMetering(store, run, now));
  const proposals = runs.flatMap((run) => readAgentPages((offset) => store.listActionProposals({ orgId, runId: run.id, limit: 1000, offset })))
    .filter((proposal) => proposal.createdAt <= now);
  const byId = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const families = new Map<number, ActionProposal[]>();
  for (const proposal of proposals) {
    let root = proposal;
    while (root.supersedesProposalId !== null) {
      const parent = byId.get(root.supersedesProposalId);
      if (!parent || parent.id >= root.id) break;
      root = parent;
    }
    if (root.version !== 1) continue;
    const family = families.get(root.id) ?? [];
    family.push(proposal);
    families.set(root.id, family);
  }
  let adoptedProposalCount = 0;
  let modifiedProposalCount = 0;
  let rejectedProposalCount = 0;
  const reasons = new Map<string, number>();
  for (const family of families.values()) {
    const approvals = family.flatMap((proposal) => store.listActionApprovals(proposal.id))
      .filter((approval) => approval.createdAt <= now).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
    if (approvals.some((approval) => approval.decision === "modified")) modifiedProposalCount += 1;
    const finalDecision = approvals.filter((approval) => approval.decision === "approved" || approval.decision === "rejected").at(-1);
    if (finalDecision?.decision === "approved") adoptedProposalCount += 1;
    if (finalDecision?.decision === "rejected") {
      rejectedProposalCount += 1;
      const reason = typeof finalDecision.modification?.reason === "string" ? finalDecision.modification.reason.trim() || "未填写" : "未填写";
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
  }
  const tasks = readAgentPages((offset) => store.listTasks({ orgId, sourceType: "agent_run", limit: 1000, offset }))
    .filter((task) => task.sourceType === "agent_run" && runIds.has(Number(task.sourceId))
      && task.createdAt <= now && task.reviewedAt !== null && task.reviewedAt <= now);
  const confirmedTaskCount = tasks.filter((task) => task.reviewResult === "CONFIRMED").length;
  const percentage = (a: number, b: number) => b === 0 ? null : Math.round(a / b * 10000) / 100;
  const durations = meters.flatMap((meter) => meter.e2eDurationMs === null ? [] : [meter.e2eDurationMs]).sort((a, b) => a - b);
  const total = (values: Array<number | null>) => values.some((value) => value !== null) ? values.reduce<number>((a, b) => a + (b ?? 0), 0) : null;
  const decidedProposalCount = adoptedProposalCount + rejectedProposalCount;
  return {
    windowDays: days, rangeStart, rangeEnd: now, runCount: runs.length,
    modelRunCount: meters.filter((meter) => meter.modelAttemptCount > 0).length,
    modelAttemptCount: meters.reduce((a, meter) => a + meter.modelAttemptCount, 0),
    toolCallCount: meters.reduce((a, meter) => a + meter.toolCallCount, 0),
    inputTokens: total(meters.map((meter) => meter.inputTokens)), outputTokens: total(meters.map((meter) => meter.outputTokens)),
    estimatedCostUsd: meters.every((meter) => (meter.modelAttemptCount === 0 && (meter.embeddingCallCount ?? 0) === 0) || meter.estimatedCostUsd !== null)
      ? total(meters.map((meter) => meter.estimatedCostUsd)) : null,
    unpricedModelCount: meters.reduce((a, meter) => a + meter.unpricedModelCount, 0),
    embeddingCallCount: meters.reduce((a, meter) => a + (meter.embeddingCallCount ?? 0), 0),
    embeddingInputTokens: total(meters.map((meter) => meter.embeddingInputTokens ?? null)),
    embeddingEstimatedCostUsd: meters.every((meter) => (meter.embeddingCallCount ?? 0) === 0 || (meter.embeddingEstimatedCostUsd ?? null) !== null)
      ? total(meters.map((meter) => meter.embeddingEstimatedCostUsd ?? null)) : null,
    unpricedEmbeddingCallCount: meters.reduce((a, meter) => a + (meter.unpricedEmbeddingCallCount ?? 0), 0),
    usageIncompleteRunCount: meters.filter((meter) => meter.modelAttemptCount > 0 && !meter.usageComplete).length,
    proposalCount: families.size, decidedProposalCount, adoptedProposalCount, modifiedProposalCount, rejectedProposalCount,
    adoptionRate: percentage(adoptedProposalCount, decidedProposalCount),
    modificationRate: percentage(modifiedProposalCount, families.size), rejectionRate: percentage(rejectedProposalCount, decidedProposalCount),
    rejectionReasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    reviewedTaskCount: tasks.length, confirmedTaskCount, taskConfirmationRate: percentage(confirmedTaskCount, tasks.length),
    e2eP50Ms: durations.length ? durations[Math.ceil(durations.length * 0.5) - 1]! : null,
    e2eP95Ms: durations.length ? durations[Math.ceil(durations.length * 0.95) - 1]! : null,
  };
}
