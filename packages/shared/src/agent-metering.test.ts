import type { AgentRunEvent, AgentModelUsage } from "./types-agent.js";
import { describe, expect, it } from "vitest";
import { buildAgentRunMetering, estimateAgentCost, parseAgentModelUsage } from "./agent-metering.js";

const usage: AgentModelUsage = { inputTokens: 100, cachedInputTokens: 40, outputTokens: 20, totalTokens: 120, requests: 1, complete: true };
const price = { inputUsdPerMillion: 2, cachedInputUsdPerMillion: 1, outputUsdPerMillion: 10 };
const run = { createdAt: "2026-11-04T00:00:00.000Z", completedAt: "2026-11-04T00:00:10.000Z" };
function event(id: number, type: string, payload: Record<string, unknown>): AgentRunEvent {
  return { id, runId: 1, sequence: id, type, payload, createdAt: `2026-11-04T00:00:0${id}.000Z` };
}
describe("Agent metering", () => {
  it("deduplicates cumulative snapshots while counting distinct fallback attempts", () => {
    const result = buildAgentRunMetering(run, [
      event(1, "model.started", { callId: "first", model: "a", provider: "openai", pricing: price }),
      event(2, "model.usage", { callId: "first", usage }), event(3, "model.usage", { callId: "first", usage }),
      event(4, "model.failed", { callId: "first" }),
      event(5, "model.started", { callId: "fallback", model: "b", provider: "openai", pricing: price }),
      event(6, "model.usage", { callId: "fallback", usage }), event(7, "model.completed", { callId: "fallback" }),
    ], []);
    expect(result).toMatchObject({ modelAttemptCount: 2, inputTokens: 200, cachedInputTokens: 80, outputTokens: 40, totalTokens: 240, usageComplete: true, e2eDurationMs: 10000 });
    expect(result.estimatedCostUsd).toBeCloseTo(0.00072, 10);
  });
  it("does not convert subscription counters or missing prices into an API invoice", () => {
    expect(estimateAgentCost(usage, price, "chatgpt-oauth")).toBeNull();
    expect(estimateAgentCost(usage, null, "openai")).toBeNull();
    expect(estimateAgentCost({ ...usage, complete: false }, price, "openai")).toBeNull();
  });
  it("keeps legacy runs and partial reports explicitly unknown", () => {
    const result = buildAgentRunMetering(run, [event(1, "model.started", { model: "old" })], []);
    expect(result).toMatchObject({ modelAttemptCount: 1, inputTokens: null, usageComplete: false, estimatedCostUsd: null });
  });
  it("rejects invalid counters and impossible cache totals", () => {
    expect(parseAgentModelUsage({ ...usage, inputTokens: -1 })).toBeNull();
    expect(parseAgentModelUsage({ ...usage, cachedInputTokens: 101 })).toBeNull();
  });
});
