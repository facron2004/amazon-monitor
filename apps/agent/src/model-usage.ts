import type { AgentModelUsage } from "@amazon-monitor/shared";

interface SdkResponse {
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    inputTokensDetails: Array<Record<string, number>>;
  };
  providerData?: unknown;
}

export function collectSdkModelUsage(responses: readonly SdkResponse[], complete: boolean): AgentModelUsage | null {
  const known = responses.filter(({ usage, providerData }) => {
    const raw = providerData !== null && typeof providerData === "object" && "usage" in providerData
      && providerData.usage !== null && typeof providerData.usage === "object" ? providerData.usage as Record<string, unknown> : null;
    return usage.totalTokens > 0 || (raw && typeof (raw.input_tokens ?? raw.prompt_tokens) === "number"
      && typeof (raw.output_tokens ?? raw.completion_tokens) === "number" && typeof raw.total_tokens === "number");
  });
  if (known.length === 0) return null;
  const sum = (field: "inputTokens" | "outputTokens" | "totalTokens") => known.reduce((total, response) => total + response.usage[field], 0);
  const cached = known.map(({ usage }) => {
    const details = usage.inputTokensDetails;
    return details.length > 0 && details.every((detail) => typeof detail.cached_tokens === "number")
      ? details.reduce((total, detail) => total + detail.cached_tokens!, 0) : null;
  });
  return {
    inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), totalTokens: sum("totalTokens"),
    cachedInputTokens: cached.every((value) => value !== null) ? cached.reduce<number>((total, value) => total + value!, 0) : null,
    requests: responses.length, complete: complete && known.length === responses.length,
  };
}
