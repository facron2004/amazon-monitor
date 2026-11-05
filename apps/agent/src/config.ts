import { parseAgentModelPrice, type AgentModelPrice } from "@amazon-monitor/shared";

export interface AgentRuntimeConfig {
  enabled: boolean;
  primaryModel: string;
  fallbackModel: string;
  reasoningEffort: "low" | "medium" | "high";
  maxTurns: number;
  maxRunDurationMs?: number;
  modelPricing?: Record<string, AgentModelPrice>;
  tracingDisabled: true;
  modelProvider?: {
    apiKey: string;
    baseURL?: string;
    useResponses: boolean;
    reasoningEnabled: boolean;
  };
}

function boundedTurns(value: string | undefined): number {
  const parsed = Number(value ?? 10);
  return Number.isFinite(parsed) ? Math.min(10, Math.max(1, Math.floor(parsed))) : 10;
}

export function agentRunDurationMs(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value)
    ? Math.min(1_800_000, Math.max(1_000, Math.floor(value))) : 600_000;
}

export function loadAgentRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): AgentRuntimeConfig {
  const effort = env.AGENT_REASONING_EFFORT;
  const modelPricing: Record<string, AgentModelPrice> = Object.create(null) as Record<string, AgentModelPrice>;
  if (env.AGENT_MODEL_PRICING_JSON) {
    const value: unknown = JSON.parse(env.AGENT_MODEL_PRICING_JSON);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("AGENT_MODEL_PRICING_JSON must be an object");
    for (const [model, input] of Object.entries(value)) {
      const price = parseAgentModelPrice(input);
      if (!price) throw new Error(`Invalid configured pricing for model ${model}`);
      modelPricing[model] = price;
    }
  }
  return {
    enabled: env.AGENT_SDK_ENABLED === "true",
    primaryModel: env.AGENT_PRIMARY_MODEL?.trim() || "gpt-5.6-sol",
    fallbackModel: env.AGENT_FALLBACK_MODEL?.trim() || "gpt-5.6-terra",
    reasoningEffort: effort === "low" || effort === "high" ? effort : "medium",
    maxTurns: boundedTurns(env.AGENT_MAX_TURNS),
    maxRunDurationMs: agentRunDurationMs(env.AGENT_RUN_TIMEOUT_MS === undefined ? undefined : Number(env.AGENT_RUN_TIMEOUT_MS)),
    tracingDisabled: true,
    ...(Object.keys(modelPricing).length > 0 ? { modelPricing } : {}),
  };
}
