import type {
  AgentModelMetering, AgentModelPrice, AgentModelUsage, AgentRun, AgentRunEvent, AgentRunMetering, AgentToolCall,
} from "./types-agent.js";
import type { ReviewEmbeddingCall } from "./types-review-embedding.js";

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseAgentModelUsage(value: unknown): AgentModelUsage | null {
  const data = record(value);
  if (!data) return null;
  const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  if (!count(data.inputTokens) || !count(data.outputTokens) || !count(data.totalTokens)
    || (data.cachedInputTokens !== null && !count(data.cachedInputTokens))
    || (data.requests !== null && !count(data.requests)) || typeof data.complete !== "boolean"
    || (typeof data.cachedInputTokens === "number" && data.cachedInputTokens > data.inputTokens)
    || data.totalTokens < data.inputTokens + data.outputTokens) return null;
  return data as unknown as AgentModelUsage;
}

export function parseAgentModelPrice(value: unknown): AgentModelPrice | null {
  const data = record(value);
  const valid = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;
  return data && valid(data.inputUsdPerMillion) && valid(data.cachedInputUsdPerMillion) && valid(data.outputUsdPerMillion)
    ? data as unknown as AgentModelPrice : null;
}

export function estimateAgentCost(usage: AgentModelUsage | null, price: AgentModelPrice | null, provider: string): number | null {
  if (!usage?.complete || !price || provider === "chatgpt-oauth" || usage.cachedInputTokens === null) return null;
  const cost = ((usage.inputTokens - usage.cachedInputTokens) * price.inputUsdPerMillion
    + usage.cachedInputTokens * price.cachedInputUsdPerMillion + usage.outputTokens * price.outputUsdPerMillion) / 1_000_000;
  return Number.isFinite(cost) ? Math.round(cost * 1e12) / 1e12 : null;
}

export function buildAgentRunMetering(
  run: Pick<AgentRun, "createdAt" | "completedAt">,
  events: readonly AgentRunEvent[],
  tools: readonly AgentToolCall[],
  embeddingCalls: readonly ReviewEmbeddingCall[] = [],
): AgentRunMetering {
  const calls = new Map<string, AgentModelMetering>();
  for (const event of events) {
    const value = event.payload;
    const callId = typeof value.callId === "string" ? value.callId : null;
    if (event.type === "model.started") {
      const id = callId ?? `legacy-${event.id}`;
      if (!calls.has(id)) calls.set(id, {
        callId: id, model: typeof value.model === "string" ? value.model : "unknown",
        provider: typeof value.provider === "string" ? value.provider : "unknown",
        startedAt: event.createdAt, completedAt: null, durationMs: null,
        usage: null, pricing: parseAgentModelPrice(value.pricing), estimatedCostUsd: null,
      });
      continue;
    }
    const call = callId ? calls.get(callId) : null;
    if (!call) continue;
    if (event.type === "model.usage") {
      const usage = parseAgentModelUsage(value.usage);
      // Usage notifications are cumulative snapshots, including OAuth updates.
      if (usage && (!call.usage || usage.totalTokens > call.usage.totalTokens
        || (usage.totalTokens === call.usage.totalTokens && (!call.usage.complete || usage.complete)))) call.usage = usage;
    } else if (event.type === "model.completed" || event.type === "model.failed") {
      call.completedAt = event.createdAt;
    }
  }
  const modelCalls = [...calls.values()].map((call) => ({
    ...call,
    completedAt: call.completedAt ?? run.completedAt,
    durationMs: duration(call.startedAt, call.completedAt ?? run.completedAt),
    estimatedCostUsd: estimateAgentCost(call.usage, call.pricing, call.provider),
  }));
  const uniqueEmbeddingCalls = [...new Map(embeddingCalls.map((call) => [call.id, call])).values()];
  const usages = modelCalls.flatMap((call) => call.usage ? [call.usage] : []);
  const knownCosts = modelCalls.flatMap((call) => call.estimatedCostUsd === null ? [] : [call.estimatedCostUsd]);
  const knownEmbeddingCosts = uniqueEmbeddingCalls.flatMap((call) =>
    call.status === "succeeded" && call.estimatedCostUsd !== null && Number.isFinite(call.estimatedCostUsd) && call.estimatedCostUsd >= 0
      ? [call.estimatedCostUsd] : []);
  const embeddingTokens = uniqueEmbeddingCalls.flatMap((call) =>
    call.status === "succeeded" && call.inputTokens !== null && Number.isSafeInteger(call.inputTokens) && call.inputTokens >= 0
      ? [call.inputTokens] : []);
  const sum = (items: number[]): number | null => items.length > 0 ? items.reduce((a, b) => a + b, 0) : null;
  const roundCost = (value: number | null): number | null => value === null ? null : Math.round(value * 1e12) / 1e12;
  const unpricedModelCount = modelCalls.length - knownCosts.length;
  const unpricedEmbeddingCallCount = uniqueEmbeddingCalls.length - knownEmbeddingCosts.length;
  const totalBillableCalls = modelCalls.length + uniqueEmbeddingCalls.length;
  const allKnownCosts = [...knownCosts, ...knownEmbeddingCosts];
  return {
    modelCalls, modelAttemptCount: modelCalls.length, toolCallCount: tools.length,
    inputTokens: sum(usages.map((usage) => usage.inputTokens)),
    cachedInputTokens: usages.length > 0 && usages.every((usage) => usage.cachedInputTokens !== null)
      ? sum(usages.map((usage) => usage.cachedInputTokens!)) : null,
    outputTokens: sum(usages.map((usage) => usage.outputTokens)),
    totalTokens: sum(usages.map((usage) => usage.totalTokens)),
    usageComplete: modelCalls.length > 0 && usages.length === modelCalls.length && usages.every((usage) => usage.complete),
    estimatedCostUsd: totalBillableCalls > 0 && unpricedModelCount === 0 && unpricedEmbeddingCallCount === 0
      ? roundCost(sum(allKnownCosts)) : null,
    knownEstimatedCostUsd: roundCost(sum(allKnownCosts)),
    unpricedModelCount,
    embeddingCalls: uniqueEmbeddingCalls,
    embeddingCallCount: uniqueEmbeddingCalls.length,
    embeddingInputTokens: uniqueEmbeddingCalls.length > 0 && embeddingTokens.length === uniqueEmbeddingCalls.length
      ? sum(embeddingTokens) : null,
    embeddingEstimatedCostUsd: uniqueEmbeddingCalls.length > 0 && unpricedEmbeddingCallCount === 0
      ? roundCost(sum(knownEmbeddingCosts)) : null,
    unpricedEmbeddingCallCount,
    e2eDurationMs: duration(run.createdAt, run.completedAt),
    modelPhaseDurationMs: sum(modelCalls.flatMap((call) => call.durationMs === null ? [] : [call.durationMs])),
    toolDurationMs: sum(tools.flatMap((tool) => {
      const ms = duration(tool.startedAt, tool.completedAt);
      return ms === null ? [] : [ms];
    })),
  };
}

function duration(start: string, end: string | null): number | null {
  if (!end) return null;
  const value = Date.parse(end) - Date.parse(start);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
