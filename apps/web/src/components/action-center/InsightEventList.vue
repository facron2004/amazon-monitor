<script setup lang="ts">
import { insightEventStatusLabels, insightEventTypeLabels, type InsightEvent } from "@amazon-monitor/shared";
import AttributionTags from "./AttributionTags.vue";
import InsightScoreBadge from "./InsightScoreBadge.vue";
import { activateRowOnKey } from "../../utils/interactive-row";

defineProps<{
  events: InsightEvent[];
  loading: boolean;
}>();

const emit = defineEmits<{
  (event: "select", value: InsightEvent): void;
}>();

function rankPath(event: InsightEvent): string {
  const previous = event.evidence.previousRank ? `#${event.evidence.previousRank}` : "-";
  const current = event.evidence.currentRank ? `#${event.evidence.currentRank}` : "-";
  return `${previous} -> ${current}`;
}

function rankDelta(event: InsightEvent): string {
  const value = event.evidence.rankChange;
  if (value === null || value === undefined) return "-";
  if (value > 0) return `上升 ${value}`;
  if (value < 0) return `下滑 ${Math.abs(value)}`;
  return "持平";
}
</script>

<template>
  <section class="event-list-panel">
    <div class="panel-title">
      <div>
        <span>事件列表</span>
        <h3>{{ events.length }} 条待判断机会</h3>
      </div>
      <small v-if="loading">加载中...</small>
    </div>

    <div v-if="events.length" class="event-list">
      <!-- Clickable card: role="button" + Enter/Space so keyboard users can
           select an event (it is an <article>, not a table row). -->
      <article
        v-for="event in events"
        :key="event.id"
        class="event-row"
        role="button"
        tabindex="0"
        @click="emit('select', event)"
        @keydown="activateRowOnKey($event, () => emit('select', event))"
      >
        <InsightScoreBadge :score="event.scoreTotal" :level="event.scoreLevel" />
        <img v-if="event.evidence.imageUrl" :src="event.evidence.imageUrl" :alt="event.eventTitle" loading="lazy" decoding="async" />
        <div v-else class="event-image-fallback">ASIN</div>
        <div class="event-main">
          <div class="event-row-topline">
            <span>{{ event.eventLevel }}</span>
            <b>{{ insightEventTypeLabels[event.eventType] }}</b>
            <small>{{ insightEventStatusLabels[event.status] }}</small>
          </div>
          <h4>{{ event.eventTitle }}</h4>
          <p>{{ event.brand || "未知品牌" }} · {{ event.asin || "品牌事件" }}</p>
          <AttributionTags :tags="event.attributionTags" />
        </div>
        <div class="event-metrics">
          <span>BSR {{ rankPath(event) }}</span>
          <strong>{{ rankDelta(event) }}</strong>
          <small v-if="event.reviewDueDate">复盘 {{ event.reviewDueDate }}</small>
          <small v-else>无复盘日</small>
        </div>
      </article>
    </div>
    <p v-else class="empty-copy">暂无洞察事件</p>
  </section>
</template>

<style scoped>
.event-list-panel {
  background: var(--apple-canvas-raised);
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  padding: 16px;
}

.panel-title {
  align-items: center;
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.panel-title span {
  color: var(--apple-label-secondary);
  display: block;
  font-size: 12px;
}

.panel-title h3 {
  color: var(--apple-label);
  font-size: 18px;
  line-height: 1.2;
  margin: 3px 0 0;
}

.event-list {
  display: grid;
  gap: 10px;
}

.event-row {
  align-items: center;
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  cursor: pointer;
  display: grid;
  gap: 12px;
  grid-template-columns: auto 72px minmax(0, 1fr) minmax(130px, auto);
  min-height: 106px;
  padding: 12px;
}

.event-row img,
.event-image-fallback {
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  height: 72px;
  object-fit: contain;
  width: 72px;
}

.event-image-fallback {
  align-items: center;
  color: var(--apple-label-secondary);
  display: flex;
  font-size: 12px;
  justify-content: center;
}

.event-main {
  min-width: 0;
}

.event-row-topline {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.event-row-topline span,
.event-row-topline b,
.event-row-topline small {
  border-radius: 999px;
  font-size: 12px;
  line-height: 1;
  padding: 5px 8px;
}

.event-row-topline span {
  background: var(--apple-red-tint);
  color: var(--apple-red-text);
}

.event-row-topline b {
  background: var(--apple-blue-tint);
  color: var(--apple-blue);
  font-weight: 600;
}

.event-row-topline small {
  background: var(--apple-canvas-sunken);
  color: var(--apple-label-secondary);
}

.event-main h4 {
  color: var(--apple-label);
  font-size: 15px;
  line-height: 1.35;
  margin: 8px 0 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.event-main p {
  color: var(--apple-label-secondary);
  font-size: 13px;
  margin: 0 0 8px;
}

.event-metrics {
  color: var(--apple-label-secondary);
  display: grid;
  gap: 4px;
  justify-items: end;
  text-align: right;
}

.event-metrics strong {
  color: var(--apple-label);
}

.empty-copy {
  color: var(--apple-label-secondary);
  margin: 0;
}

@media (max-width: 760px) {
  .event-row {
    grid-template-columns: auto 64px minmax(0, 1fr);
  }

  .event-metrics {
    grid-column: 1 / -1;
    justify-items: start;
    text-align: left;
  }
}
</style>
