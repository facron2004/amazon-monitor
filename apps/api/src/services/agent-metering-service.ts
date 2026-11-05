import { buildAgentRunMetering, type AgentRun } from "@amazon-monitor/shared";
import type { Store } from "../store.js";

export function readAgentPages<T>(read: (offset: number) => T[]): T[] {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = read(offset);
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

export function getAgentRunMetering(store: Store, run: AgentRun, asOf?: string) {
  const events = readAgentPages((offset) => store.listAgentMeteringEvents(run.id, offset, 1000))
    .filter((event) => !asOf || event.createdAt <= asOf);
  const tools = readAgentPages((offset) => store.listAgentToolCalls(run.id, 1000, offset))
    .filter((tool) => !asOf || tool.startedAt <= asOf)
    .map((tool) => asOf && tool.completedAt && tool.completedAt > asOf ? { ...tool, completedAt: null } : tool);
  return buildAgentRunMetering(asOf && run.completedAt && run.completedAt > asOf ? { ...run, completedAt: null } : run, events, tools);
}
