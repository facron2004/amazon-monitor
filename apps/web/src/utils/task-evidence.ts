import type { Task, TaskMetricEntry } from "@amazon-monitor/shared";
import { parseTaskMetricEntries } from "./task-metrics.js";

export interface TaskEvidenceRow {
  label: string;
  before: string | null;
  after: string | null;
  unit: string | null;
}

export function taskEvidenceRows(task: Pick<Task, "resultBeforeJson" | "resultAfterJson"> | null): TaskEvidenceRow[] {
  if (!task) return [];
  const rows = new Map<string, TaskEvidenceRow>();
  for (const [side, entries] of [["before", parseTaskMetricEntries(task.resultBeforeJson)], ["after", parseTaskMetricEntries(task.resultAfterJson)]] as const) {
    for (const entry of entries) {
      const key = `${entry.label}\u0000${entry.unit ?? ""}`;
      const row = rows.get(key) ?? { label: entry.label, before: null, after: null, unit: entry.unit ?? null };
      row[side] = entry.value;
      rows.set(key, row);
    }
  }
  return [...rows.values()];
}

export function formatEvidenceEntry(entry: TaskMetricEntry): string {
  return `${entry.label}: ${entry.value}${entry.unit ? ` ${entry.unit}` : ""}`;
}
