import { buildAgentRunMetering, type AgentRun, type AgentToolCall } from "@amazon-monitor/shared";
import type { Store } from "../store.js";

export function readAgentPages<T>(read: (offset: number) => T[]): T[] {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = read(offset);
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

function extractEmbeddingCallIds(tools: AgentToolCall[]): string[] {
  const ids: string[] = [];
  for (const tool of tools) {
    const data = tool.result?.data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) continue;
    const embedding = (data as Record<string, unknown>).embedding;
    if (typeof embedding !== "object" || embedding === null || Array.isArray(embedding)) continue;
    const callIds = (embedding as Record<string, unknown>).callIds;
    if (!Array.isArray(callIds)) continue;
    for (const id of callIds) {
      if (typeof id === "string" && id.trim().length > 0) ids.push(id);
    }
  }
  return [...new Set(ids)];
}

export function getAgentRunMetering(store: Store, run: AgentRun, asOf?: string) {
  const events = readAgentPages((offset) => store.listAgentMeteringEvents(run.id, offset, 1000))
    .filter((event) => !asOf || event.createdAt <= asOf);
  const tools = readAgentPages((offset) => store.listAgentToolCalls(run.id, 1000, offset))
    .filter((tool) => !asOf || tool.startedAt <= asOf)
    .map((tool) => asOf && tool.completedAt && tool.completedAt > asOf ? { ...tool, completedAt: null } : tool);
  const embeddingCallIds = extractEmbeddingCallIds(tools);
  const embeddingCalls = embeddingCallIds.length > 0
    ? store.listReviewEmbeddingCallsByIds(run.orgId, embeddingCallIds)
        .filter((call) => !asOf || call.startedAt <= asOf)
        .map((call) => asOf && call.completedAt && call.completedAt > asOf ? { ...call, completedAt: null } : call)
    : [];
  return buildAgentRunMetering(
    asOf && run.completedAt && run.completedAt > asOf ? { ...run, completedAt: null } : run,
    events,
    tools,
    embeddingCalls,
  );
}
