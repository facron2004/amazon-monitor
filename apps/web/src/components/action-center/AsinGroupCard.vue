<script setup lang="ts">
import { computed } from "vue";
import { AlertTriangle, CheckCircle2, Eye, EyeOff, PackageSearch, Star } from "@lucide/vue";
import { ElButton, ElTag } from "element-plus";
import {
  insightEventTypeLabels,
  type AsinWatchLevel,
  type InsightEvent,
  type InsightEventStatus
} from "@amazon-monitor/shared";
import type { AsinGroupedView } from "../../stores/insightEvents";
import { useWriteAccess } from "../../composables/useWriteAccess";
import InsightScoreBadge from "./InsightScoreBadge.vue";
import AttributionTags from "./AttributionTags.vue";
import StrategyTags from "./StrategyTags.vue";

const props = defineProps<{
  group: AsinGroupedView;
  expanded: boolean;
}>();

const emit = defineEmits<{
  (event: "select", value: InsightEvent): void;
  (event: "toggle-expand", asin: string): void;
  (event: "watch-state", insight: InsightEvent, level: AsinWatchLevel): void;
  (event: "status", id: string, status: InsightEventStatus): void;
}>();

const { canWrite } = useWriteAccess();

const eventCount = computed(() => props.group.events.length);
const triggeredTypes = computed(() => {
  const seen = new Set<string>();
  const out: Array<{ type: InsightEvent["eventType"]; label: string }> = [];
  for (const event of props.group.events) {
    if (seen.has(event.eventType)) continue;
    seen.add(event.eventType);
    out.push({ type: event.eventType, label: insightEventTypeLabels[event.eventType] });
  }
  return out;
});

const rankSummary = computed(() => {
  const representative = props.group.representative;
  const previous = representative.evidence.previousRank;
  const current = representative.evidence.currentRank;
  if (previous === null && current === null) return "排名未采集";
  if (previous === null) return `新进 #${current}`;
  if (current === null) return `跌出 #${previous}`;
  return `#${previous} -> #${current}`;
});

const watchLabel = computed(() => {
  switch (props.group.watchLevel) {
    case "CORE":
      return "核心竞品";
    case "NORMAL":
      return "普通竞品";
    case "POTENTIAL":
      return "潜在竞品";
    case "IGNORED":
      return "已忽略";
    default:
      return null;
  }
});

function levelTagType(level: InsightEvent["eventLevel"]): "danger" | "warning" | "info" {
  if (level === "P0") return "danger";
  if (level === "P1") return "warning";
  return "info";
}

function watchTagType(): "danger" | "warning" | "info" {
  if (props.group.watchLevel === "CORE") return "danger";
  if (props.group.watchLevel === "POTENTIAL") return "warning";
  return "info";
}

const dualScoreTitle = computed(() => {
  const opportunity = props.group.opportunityReasons.join(" / ") || "暂无机会解释";
  const risk = props.group.riskReasons.join(" / ") || "暂无风险解释";
  return `机会分 ${props.group.opportunityScore}：${opportunity}；风险分 ${props.group.riskScore}：${risk}`;
});

function stopAnd(event: Event, action: () => void): void {
  event.stopPropagation();
  action();
}

function markCore(event: Event): void {
  stopAnd(event, () => emit("watch-state", props.group.representative, "CORE"));
}

function markWatch(event: Event): void {
  stopAnd(event, () => {
    emit("watch-state", props.group.representative, "POTENTIAL");
    emit("status", props.group.representative.id, "WATCHING");
  });
}

function markHandled(event: Event): void {
  stopAnd(event, () => emit("status", props.group.representative.id, "FOLLOWED"));
}

function markIgnored(event: Event): void {
  stopAnd(event, () => {
    emit("watch-state", props.group.representative, "IGNORED");
    emit("status", props.group.representative.id, "IGNORED");
  });
}
</script>

<template>
  <article :class="['asin-card', `level-${group.topLevel}`, { 'is-expanded': expanded, 'is-core': group.watchLevel === 'CORE' }]">
    <header class="asin-card-head" @click="emit('toggle-expand', group.asin)">
      <InsightScoreBadge :score="group.scoreTotal" :level="group.representative.scoreLevel" />
      <img
        v-if="group.representative.evidence.imageUrl"
        :src="group.representative.evidence.imageUrl"
        :alt="group.representative.eventTitle"
        loading="lazy"
        decoding="async"
      />
      <div v-else class="asin-card-fallback">ASIN</div>
      <div class="asin-card-meta">
        <div class="asin-card-topline">
          <ElTag :type="levelTagType(group.topLevel)" effect="light" round>{{ group.topLevel }}</ElTag>
          <ElTag v-if="watchLabel" :type="watchTagType()" effect="plain" round>{{ watchLabel }}</ElTag>
          <ElTag effect="plain" round>{{ eventCount }} 条事件</ElTag>
        </div>
        <h4>{{ group.representative.brand || "未知品牌" }} / {{ group.asin }}</h4>
        <p>{{ rankSummary }}</p>
        <div class="asin-dual-scores" :title="dualScoreTitle">
          <span class="score-pill is-opportunity">机会 {{ group.opportunityScore }}</span>
          <span class="score-pill is-risk">风险 {{ group.riskScore }}</span>
        </div>
      </div>
      <div class="asin-card-side">
        <span v-if="eventCount > 1" class="more-pill">
          <AlertTriangle :size="13" />
          多事件触发
        </span>
        <span class="toggle-hint">{{ expanded ? "收起" : "展开" }}</span>
      </div>
    </header>

    <div class="asin-quick-actions" @click.stop>
      <ElButton size="small" plain :disabled="!canWrite || group.watchLevel === 'CORE'" @click="markCore">
        <Star :size="13" />
        <span>加入核心竞品</span>
      </ElButton>
      <ElButton size="small" plain :disabled="!canWrite" @click="markWatch">
        <Eye :size="13" />
        <span>加入观察池</span>
      </ElButton>
      <ElButton size="small" plain :disabled="!canWrite" @click="markHandled">
        <CheckCircle2 :size="13" />
        <span>标记已处理</span>
      </ElButton>
      <ElButton size="small" plain :disabled="!canWrite" @click="markIgnored">
        <EyeOff :size="13" />
        <span>忽略</span>
      </ElButton>
    </div>

    <section v-if="expanded" class="asin-card-body">
      <div class="trigger-list">
        <p class="block-title">触发事件 ({{ eventCount }})</p>
        <ul>
          <li v-for="triggered in triggeredTypes" :key="triggered.type">
            <span class="trigger-type">{{ triggered.label }}</span>
            <span class="trigger-meta">{{ group.events.find((event) => event.eventType === triggered.type)?.eventTitle }}</span>
          </li>
        </ul>
      </div>

      <div v-if="group.attributionTags.length" class="tag-block">
        <p class="block-title">归因标签</p>
        <AttributionTags :tags="group.attributionTags" />
      </div>

      <div v-if="group.strategyTags.length" class="tag-block">
        <p class="block-title">策略标签</p>
        <StrategyTags :tags="group.strategyTags" />
      </div>

      <div v-if="group.representative.suggestedAction" class="suggested-block">
        <p class="block-title">建议动作</p>
        <p class="suggested-text">{{ group.representative.suggestedAction }}</p>
      </div>

      <ul class="event-mini-list">
        <li v-for="event in group.events" :key="event.id" @click.stop="emit('select', event)">
          <PackageSearch :size="14" />
          <span class="mini-title">{{ insightEventTypeLabels[event.eventType] }}</span>
          <span class="mini-score">{{ event.scoreTotal }} 分</span>
          <ElButton type="primary" size="small" class="mini-open" @click.stop="emit('select', event)">
            <Eye :size="13" />
            <span>打开详情</span>
          </ElButton>
        </li>
      </ul>
    </section>
  </article>
</template>

<style scoped>
.asin-card {
  background: var(--apple-canvas-raised);
  border: 1px solid var(--apple-separator);
  border-radius: var(--radius-card);
  display: flex;
  flex-direction: column;
  gap: var(--density-panel-gap);
  padding: var(--density-panel-pad);
  transition: border-color 0.15s, box-shadow 0.15s;
}

.asin-card:hover {
  border-color: var(--apple-label-tertiary);
}

.asin-card.is-expanded {
  border-color: var(--apple-blue);
  box-shadow: 0 0 0 1px var(--apple-blue-tint-strong);
}

.asin-card.is-core {
  background: var(--apple-orange-tint);
}

.asin-card-head {
  align-items: center;
  cursor: pointer;
  display: grid;
  gap: var(--density-cell-pad-x);
  grid-template-columns: auto var(--density-row-h-media) minmax(0, 1fr) auto;
}

.asin-card-head img,
.asin-card-fallback {
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--apple-separator);
  border-radius: var(--radius-control);
  height: var(--density-row-h-media);
  object-fit: contain;
  width: var(--density-row-h-media);
}

.asin-card-fallback {
  align-items: center;
  color: var(--apple-label-secondary);
  display: flex;
  font-size: var(--text-2xs);
  justify-content: center;
}

.asin-card-meta {
  min-width: 0;
}

.asin-card-topline {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.asin-card-meta h4 {
  color: var(--apple-label);
  font-size: var(--text-base);
  margin: var(--space-1) 0 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asin-card-meta p {
  color: var(--apple-label-secondary);
  font-size: var(--text-xs);
  margin: 0;
}

.asin-dual-scores {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  margin-top: var(--density-cell-pad-y);
}

/* chip / 标签行高 24px */
.score-pill {
  align-items: center;
  border-radius: var(--radius-full);
  display: inline-flex;
  font-size: var(--text-2xs);
  font-weight: 700;
  min-height: var(--density-icon-button-h);
  padding: 0 8px;
}

.score-pill.is-opportunity {
  background: var(--apple-green-tint);
  color: var(--apple-green-text);
}

.score-pill.is-risk {
  background: var(--apple-red-tint);
  color: var(--apple-red-text);
}

.asin-quick-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.asin-card-side {
  align-items: flex-end;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  text-align: right;
}

.more-pill {
  align-items: center;
  background: var(--apple-orange-tint);
  border-radius: var(--radius-full);
  color: var(--apple-orange-text);
  display: inline-flex;
  font-size: var(--text-2xs);
  gap: var(--space-1);
  min-height: var(--density-icon-button-h);
  padding: 0 8px;
}

.toggle-hint {
  color: var(--apple-label-secondary);
  font-size: var(--text-xs);
}

.asin-card-body {
  border-top: 1px dashed var(--apple-separator);
  display: grid;
  gap: var(--density-panel-gap);
  padding-top: var(--density-cell-pad-y);
}

.block-title {
  color: var(--apple-label-secondary);
  font-size: var(--text-2xs);
  font-weight: 600;
  letter-spacing: 0.04em;
  margin: 0 0 var(--space-1);
  text-transform: uppercase;
}

.trigger-list ul {
  display: grid;
  gap: var(--space-1);
  list-style: none;
  margin: 0;
  padding: 0;
}

/* 标签行高 24px */
.trigger-list li {
  align-items: center;
  display: grid;
  gap: var(--space-1);
  grid-template-columns: minmax(120px, auto) minmax(0, 1fr);
  min-height: var(--density-icon-button-h);
}

.trigger-type {
  align-items: center;
  background: var(--apple-canvas-sunken);
  border-radius: var(--radius-full);
  color: var(--apple-label-secondary);
  display: inline-flex;
  font-size: var(--text-2xs);
  min-height: var(--density-icon-button-h);
  padding: 0 8px;
}

.trigger-meta {
  color: var(--apple-label);
  font-size: var(--text-xs);
}

.tag-block,
.suggested-block {
  background: var(--apple-canvas-sunken);
  border-radius: var(--radius-control);
  padding: var(--density-cell-pad-y) var(--density-cell-pad-x);
}

.suggested-text {
  color: var(--apple-label);
  font-size: var(--text-base);
  margin: 0;
}

.event-mini-list {
  display: grid;
  gap: var(--space-1);
  list-style: none;
  margin: 0;
  padding: 0;
}

/* 事件行高 28px */
.event-mini-list li {
  align-items: center;
  background: var(--apple-canvas-sunken);
  border-radius: var(--radius-control);
  cursor: pointer;
  display: grid;
  gap: var(--space-2);
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  min-height: var(--density-row-h);
  padding: 0 var(--density-cell-pad-x);
  transition: background 0.15s;
}

.event-mini-list li:hover {
  background: var(--apple-blue-tint);
}

.mini-title {
  color: var(--apple-label);
  font-size: var(--text-xs);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mini-score {
  color: var(--apple-label-secondary);
  font-size: var(--text-2xs);
}

.mini-open {
  align-items: center;
  display: inline-flex;
  gap: var(--space-1);
}

@media (max-width: 760px) {
  .asin-card-head {
    grid-template-columns: auto var(--density-media-thumb) minmax(0, 1fr);
  }

  .asin-card-side {
    grid-column: 1 / -1;
    flex-direction: row;
    justify-content: space-between;
  }
}
</style>
