<script setup lang="ts">
import { computed } from "vue";
import { AlertTriangle, CheckCircle2, Clock4 } from "@lucide/vue";
import type { CollectionFreshness } from "@amazon-monitor/shared";
import {
  snapshotDataSourceLabel,
  snapshotSyncStatusLabel
} from "../utils/snapshotProvenance";
import { summarizeCollectorError } from "../utils/collector-error-display";
import { isConfiguredFreshness } from "../utils/freshness";

type Severity = "fresh" | "aging" | "stale" | "failed" | "empty" | "unknown";

const props = defineProps<{
  freshness: CollectionFreshness[];
  unavailable?: boolean;
  lastSuccessAt?: string | null;
}>();

function ageHours(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return null;
  return Math.max(0, ms / 3_600_000);
}

function ageLabel(iso: string | null): string {
  const hours = ageHours(iso);
  if (hours === null) return "暂无数据";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} 分钟前`;
  if (hours < 24) return `${Math.round(hours)} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

function evidenceTime(item: CollectionFreshness | null): string | null {
  return item?.lastSyncedAt ?? item?.lastCompletedAt ?? null;
}

function severity(item: CollectionFreshness | null, staleHours: number): Severity {
  if (!item || !evidenceTime(item)) return "empty";
  if (item.syncStatus === "failed" || item.lastStatus === "failed") return "failed";
  const age = ageHours(evidenceTime(item)) ?? 0;
  if (age < staleHours / 2) return "fresh";
  if (age < staleHours) return "aging";
  return "stale";
}

function iconFor(value: Severity) {
  if (value === "failed" || value === "stale" || value === "unknown") return AlertTriangle;
  if (value === "empty") return Clock4;
  return CheckCircle2;
}

interface FreshnessEntry {
  kind: CollectionFreshness["taskType"];
  label: string;
  item: CollectionFreshness | null;
  severity: Severity;
}

function details(entry: FreshnessEntry): string {
  const item = entry.item;
  if (!item) return `${entry.label}：暂无采集记录`;
  const parts = [
    `${entry.label}数据`,
    `来源：${snapshotDataSourceLabel(item.dataSource)}`,
    `状态：${snapshotSyncStatusLabel(item.syncStatus)}`,
    `更新时间：${item.lastSyncedAt ?? item.lastCompletedAt ?? "暂无"}`
  ];
  const failureSummary = summarizeCollectorError(item.syncError);
  if (failureSummary) parts.push(`失败原因：${failureSummary}`);
  return parts.join("；");
}

const entries = computed<FreshnessEntry[]>(() => [
  buildEntry("keyword", "关键词", 72),
  buildEntry("category", "类目", 12),
  buildEntry("review_voc", "VOC", 72)
].filter((entry) => isConfiguredFreshness(entry.item)));

function buildEntry(
  kind: CollectionFreshness["taskType"],
  label: string,
  staleHours: number
): FreshnessEntry {
  const item = props.freshness.find((candidate) => candidate.taskType === kind) ?? null;
  return { kind, label, item, severity: severity(item, staleHours) };
}

/**
 * The toolbar keeps one aggregate badge so the chrome stays a single
 * 20px row; the per-source breakdown moves into the tooltip. The worst
 * source drives both the colour and the reported age.
 */
const SEVERITY_RANK: Record<Severity, number> = {
  fresh: 0,
  aging: 1,
  empty: 2,
  stale: 3,
  failed: 4,
  unknown: 5
};

const aggregate = computed<FreshnessEntry | null>(() => {
  let worst: FreshnessEntry | null = null;
  for (const entry of entries.value) {
    if (!worst) {
      worst = entry;
      continue;
    }
    const rank = SEVERITY_RANK[entry.severity] - SEVERITY_RANK[worst.severity];
    if (rank > 0) {
      worst = entry;
      continue;
    }
    const entryAge = ageHours(evidenceTime(entry.item)) ?? 0;
    const worstAge = ageHours(evidenceTime(worst.item)) ?? 0;
    if (rank === 0 && entryAge > worstAge) worst = entry;
  }
  return worst;
});

const aggregateSeverity = computed<Severity>(() => props.unavailable ? "unknown" : aggregate.value?.severity ?? "empty");

const aggregateAge = computed(() => {
  if (props.unavailable) return "读取失败";
  if (entries.value.length === 0) return "未配置";
  const entry = aggregate.value;
  if (!entry) return "暂无数据";
  const time = evidenceTime(entry.item);
  if (!time) return "暂无采集记录";
  return ageLabel(time);
});

const aggregateDetail = computed(() => {
  const lastKnown = entries.value.length
    ? entries.value.map((entry) => details(entry)).join("\n")
    : "尚未配置关键词、类目或 VOC 采集目标";
  return props.unavailable
    ? `当前状态读取失败；最后成功检查：${props.lastSuccessAt ?? "从未成功"}\n${lastKnown}`
    : lastKnown;
});
</script>

<template>
  <span
    class="freshness-chip"
    :class="`is-${aggregateSeverity}`"
    :title="aggregateDetail"
    :aria-label="aggregateDetail"
    role="status"
    tabindex="0"
  >
    <component :is="iconFor(aggregateSeverity)" class="freshness-icon" :size="12" />
    <span class="freshness-identity">
      <strong>数据</strong>
      <span class="freshness-status">{{ aggregateAge }}</span>
    </span>
  </span>
</template>

<style scoped>
.freshness-chip {
  align-items: center;
  border: 1px solid transparent;
  border-radius: var(--radius-xs);
  display: inline-flex;
  font-size: 11px;
  gap: 4px;
  line-height: 1;
  min-height: 20px;
  padding: 0 7px;
  white-space: nowrap;
}

.freshness-chip:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}

.freshness-identity {
  align-items: center;
  display: inline-flex;
  gap: 4px;
}

.freshness-status {
  font-weight: 600;
}

.is-fresh {
  background: var(--color-success-bg);
  border-color: var(--border-success);
  color: var(--color-success-text);
}

.is-aging {
  background: var(--color-warning-bg);
  border-color: var(--border-warning);
  color: var(--color-warning-text);
}

.is-stale,
.is-failed,
.is-unknown {
  background: var(--color-danger-bg);
  border-color: var(--border-danger);
  color: var(--color-danger-text);
}

.is-empty {
  background: var(--apple-canvas-sunken);
  border-color: var(--border-color);
  color: var(--text-secondary);
}
</style>
