import { parseAgentModelUsage } from "@amazon-monitor/shared";
import { isRecord } from "./codex-app-server-utils.js";

/** Contract generated from bundled Codex 0.146.0: thread/tokenUsage/updated. */
export function parseCodexTokenUsage(params: unknown, threadId: string, turnId: string | null) {
  if (!isRecord(params) || params.threadId !== threadId || (turnId && params.turnId !== turnId)
    || !isRecord(params.tokenUsage) || !isRecord(params.tokenUsage.total)) return null;
  const total = params.tokenUsage.total;
  return parseAgentModelUsage({ inputTokens: total.inputTokens, cachedInputTokens: total.cachedInputTokens,
    outputTokens: total.outputTokens, totalTokens: total.totalTokens, requests: null, complete: false });
}
