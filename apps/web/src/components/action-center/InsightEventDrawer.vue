<script setup lang="ts">
import { computed, ref } from "vue";
import { ExternalLink, X } from "@lucide/vue";
import type {
  AiCompetitorAnalysisResponse,
  AsinWatchLevel,
  AsinWatchState,
  BrandPlaybookProfile,
  BsrRankHistory,
  InsightEvent,
  InsightEventNote,
  InsightEventStatus,
  InsightReviewResult,
  ProductPriceHistory,
  Task
} from "@amazon-monitor/shared";
import { inferInsightEventStrategyTags } from "@amazon-monitor/shared";
import AttributionTags from "./AttributionTags.vue";
import ActionCompetitorAgentPanel from "./ActionCompetitorAgentPanel.vue";
import ActionEvidenceDeltaPanel from "./ActionEvidenceDeltaPanel.vue";
import ActionImpactSnapshotPanel from "./ActionImpactSnapshotPanel.vue";
import ActionLinkedTasksPanel from "./ActionLinkedTasksPanel.vue";
import ActionRecommendationCard from "./ActionRecommendationCard.vue";
import ActionNoteTimeline from "./ActionNoteTimeline.vue";
import ActionReviewCheckpointPanel from "./ActionReviewCheckpointPanel.vue";
import ActionScoreBreakdownPanel from "./ActionScoreBreakdownPanel.vue";
import BrandPlaybookCard from "./BrandPlaybookCard.vue";
import BsrTrendCard from "./BsrTrendCard.vue";
import InsightEventActionPanel from "./InsightEventActionPanel.vue";
import InsightScoreBadge from "./InsightScoreBadge.vue";
import PriceTimelineCard from "./PriceTimelineCard.vue";
import StrategyTags from "./StrategyTags.vue";
import { useDialogA11y } from "../../composables/useDialogA11y";

const props = withDefaults(defineProps<{
  event: InsightEvent | null;
  currentDate: string;
  watchState: AsinWatchState | null;
  brandPlaybook?: BrandPlaybookProfile | null;
  brandPlaybookLoading?: boolean;
  noteHistory?: InsightEventNote[];
  noteHistoryLoading?: boolean;
  linkedTasks?: Task[];
  linkedTasksLoading?: boolean;
  linkedTasksError?: string;
  competitorAnalysis?: AiCompetitorAnalysisResponse | null;
  competitorAnalysisLoading?: boolean;
  competitorAnalysisError?: string;
  bsrHistory?: BsrRankHistory[];
  bsrHistoryLoading?: boolean;
  priceHistory?: ProductPriceHistory[];
  priceHistoryLoading?: boolean;
}>(), {
  brandPlaybook: null,
  brandPlaybookLoading: false,
  noteHistory: () => [],
  noteHistoryLoading: false,
  linkedTasks: () => [],
  linkedTasksLoading: false,
  linkedTasksError: "",
  competitorAnalysis: null,
  competitorAnalysisLoading: false,
  competitorAnalysisError: "",
  bsrHistory: () => [],
  bsrHistoryLoading: false,
  priceHistory: () => [],
  priceHistoryLoading: false
});

const emit = defineEmits<{
  (event: "close"): void;
  (event: "status", id: string, status: InsightEventStatus, reviewDueDate?: string | null): void;
  (event: "note", id: string, note: string): void;
  (event: "assignee", id: string, assignee: string | null): void;
  (event: "watch", id: string): void;
  (event: "watch-state", insight: InsightEvent, level: AsinWatchLevel): void;
  (event: "review", id: string, result: InsightReviewResult, note?: string | null): void;
  (event: "convert-to-task", insight: InsightEvent): void;
  (event: "analyze-competitor", insight: InsightEvent): void;
}>();

const strategyTags = computed(() => props.event ? inferInsightEventStrategyTags(props.event) : []);

const drawerRef = ref<HTMLElement | null>(null);
useDialogA11y({
  open: () => props.event !== null,
  onClose: () => emit("close"),
  containerRef: drawerRef
});

function emitStatus(id: string, status: InsightEventStatus, reviewDueDate?: string | null): void {
  emit("status", id, status, reviewDueDate);
}

function emitNote(id: string, note: string): void {
  emit("note", id, note);
}

function emitAssignee(id: string, assignee: string | null): void {
  emit("assignee", id, assignee);
}

function emitWatch(id: string): void {
  emit("watch", id);
}

function emitWatchState(insight: InsightEvent, level: AsinWatchLevel): void {
  emit("watch-state", insight, level);
}

function emitReview(id: string, result: InsightReviewResult, note?: string | null): void {
  emit("review", id, result, note);
}

function emitConvertToTask(insight: InsightEvent): void {
  emit("convert-to-task", insight);
}

function emitAnalyzeCompetitor(insight: InsightEvent): void {
  emit("analyze-competitor", insight);
}

function openProduct(): void {
  const url = props.event?.evidence.productUrl;
  if (url) {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
</script>

<template>
  <div v-if="event" class="drawer-backdrop" @click="emit('close')"></div>
  <aside
    v-if="event"
    ref="drawerRef"
    class="event-drawer"
    role="dialog"
    aria-modal="true"
    aria-label="洞察事件详情"
    tabindex="-1"
    @click.stop
  >
    <button class="icon-button drawer-close" type="button" aria-label="关闭" @click="emit('close')">
      <X :size="18" />
    </button>

    <div class="drawer-title">
      <InsightScoreBadge :score="event.scoreTotal" :level="event.scoreLevel" />
      <div>
        <span>{{ event.eventLevel }} / {{ event.eventType }}</span>
        <h2>{{ event.eventTitle }}</h2>
        <p>{{ event.brand || "未知品牌" }} / {{ event.asin || "品牌事件" }}</p>
      </div>
    </div>

    <img v-if="event.evidence.imageUrl" class="drawer-image" :src="event.evidence.imageUrl" :alt="event.eventTitle" loading="lazy" decoding="async" />

    <ActionRecommendationCard :event="event" :current-date="currentDate" />
    <ActionCompetitorAgentPanel
      :analysis="competitorAnalysis"
      :loading="competitorAnalysisLoading"
      :error="competitorAnalysisError"
      @analyze="emitAnalyzeCompetitor(event)"
    />
    <ActionReviewCheckpointPanel :event="event" :current-date="currentDate" />
    <ActionImpactSnapshotPanel :event="event" />
    <ActionEvidenceDeltaPanel :event="event" />

    <section class="drawer-section">
      <h3>归因</h3>
      <AttributionTags :tags="event.attributionTags" />
      <div v-if="strategyTags.length" class="strategy-tag-block">
        <small>策略标签</small>
        <StrategyTags :tags="strategyTags" />
      </div>
      <p>{{ event.eventSummary }}</p>
    </section>

    <section class="drawer-section">
      <h3>证据</h3>
      <dl class="evidence-grid">
        <div><dt>BSR</dt><dd>{{ event.evidence.previousRank ? `#${event.evidence.previousRank}` : "-" }} -> {{ event.evidence.currentRank ? `#${event.evidence.currentRank}` : "-" }}</dd></div>
        <div><dt>价格</dt><dd>{{ event.evidence.priceBefore ?? "-" }} -> {{ event.evidence.priceAfter ?? "-" }}</dd></div>
        <div><dt>Review</dt><dd>{{ event.evidence.reviewCountBefore ?? "-" }} -> {{ event.evidence.reviewCountAfter ?? "-" }}</dd></div>
        <div><dt>复盘日</dt><dd>{{ event.reviewDueDate || "-" }}</dd></div>
        <div v-if="event.evidence.dealType || event.evidence.couponBefore || event.evidence.couponAfter"><dt>活动</dt><dd>{{ event.evidence.dealType || event.evidence.couponBefore || event.evidence.couponAfter }}</dd></div>
      </dl>
      <ul>
        <li v-for="item in event.evidence.evidenceItems" :key="item">{{ item }}</li>
      </ul>
    </section>

    <BsrTrendCard
      v-if="event.asin"
      class="drawer-section"
      :rows="bsrHistory"
      :loading="bsrHistoryLoading"
    />

    <PriceTimelineCard
      v-if="event.asin"
      class="drawer-section"
      :rows="priceHistory"
      :loading="priceHistoryLoading"
      :asin="event.asin"
      :category-id="event.categoryId"
    />

    <BrandPlaybookCard
      v-if="event.brand && event.categoryId !== null"
      class="drawer-section"
      :profile="brandPlaybook"
      :loading="brandPlaybookLoading"
    />

    <ActionScoreBreakdownPanel class="drawer-section" :event="event" />

    <InsightEventActionPanel
      :event="event"
      :current-date="currentDate"
      :watch-state="watchState"
      @status="emitStatus"
      @note="emitNote"
      @assignee="emitAssignee"
      @watch="emitWatch"
      @watch-state="emitWatchState"
      @review="emitReview"
      @convert-to-task="emitConvertToTask"
    />

    <ActionLinkedTasksPanel
      :tasks="linkedTasks"
      :loading="linkedTasksLoading"
      :error="linkedTasksError"
    />

    <ActionNoteTimeline
      :notes="noteHistory"
      :current-note="event.userNote"
      :loading="noteHistoryLoading"
    />

    <button v-if="event.evidence.productUrl" class="drawer-link" type="button" @click="openProduct">
      <ExternalLink :size="16" />
      <span>打开 Amazon</span>
    </button>
  </aside>
</template>

<style scoped>
.drawer-backdrop {
  background: rgba(15, 23, 42, 0.32);
  inset: 0;
  position: fixed;
  z-index: 40;
}

.event-drawer {
  background: var(--apple-canvas-raised);
  border-left: 1px solid var(--apple-separator);
  bottom: 0;
  box-shadow: var(--shadow-lg);
  overflow-y: auto;
  padding: 22px;
  position: fixed;
  right: 0;
  top: 0;
  width: min(520px, 100vw);
  z-index: 41;
}

.drawer-close {
  position: absolute;
  right: 14px;
  top: 14px;
}

.drawer-title {
  align-items: center;
  display: grid;
  gap: 14px;
  grid-template-columns: auto minmax(0, 1fr);
  padding-right: 32px;
}

.drawer-title span {
  color: var(--apple-label-secondary);
  font-size: 12px;
}

.drawer-title h2 {
  color: var(--apple-label);
  font-size: 20px;
  line-height: 1.25;
  margin: 4px 0;
}

.drawer-title p,
.drawer-section p {
  color: var(--apple-label-secondary);
  line-height: 1.6;
  margin: 6px 0 0;
}

.drawer-image {
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  height: 180px;
  margin-top: 18px;
  object-fit: contain;
  width: 100%;
}

.drawer-section {
  border-top: 1px solid var(--apple-separator);
  margin-top: 18px;
  padding-top: 16px;
}

.drawer-section h3 {
  color: var(--apple-label);
  font-size: 15px;
  margin: 0 0 10px;
}

.strategy-tag-block {
  display: grid;
  gap: 7px;
  margin-top: 10px;
}

.strategy-tag-block > small {
  color: var(--apple-label-secondary);
}

.evidence-grid {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.evidence-grid div {
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  padding: 10px;
}

.evidence-grid dt {
  color: var(--apple-label-secondary);
  display: block;
  font-size: 12px;
}

.evidence-grid dd {
  color: var(--apple-label);
  font-weight: 700;
  margin: 4px 0 0;
}

ul {
  color: var(--apple-label-secondary);
  margin: 10px 0 0;
  padding-left: 18px;
}

button {
  background: var(--apple-canvas-raised);
  border: 1px solid var(--apple-separator-opaque);
  border-radius: 8px;
  cursor: pointer;
  font: inherit;
  padding: 8px 10px;
}

.drawer-link {
  align-items: center;
  display: flex;
  gap: 8px;
  justify-content: center;
  margin-top: 18px;
  width: 100%;
}
</style>
