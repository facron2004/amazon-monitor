<script setup lang="ts">
import { computed } from "vue";
import { BellRing, SearchCheck, ShieldAlert } from "@lucide/vue";
import type {
  AiActionFeedbackValue,
  AiDailyBriefResponse,
  AlertLog,
  DashboardOverviewResponse,
  InsightEvent,
  KeywordMonitor,
  WorkerStatus
} from "@amazon-monitor/shared";
import OverviewAlertsPanel from "./OverviewAlertsPanel.vue";
import OverviewKeywordHealthPanel from "./OverviewKeywordHealthPanel.vue";
import OverviewTopActionsPanel from "./OverviewTopActionsPanel.vue";
import OverviewOperationsPanel from "./OverviewOperationsPanel.vue";
import OverviewActivityFeed from "./OverviewActivityFeed.vue";

interface Props {
  keywords: KeywordMonitor[];
  highAlerts: AlertLog[];
  pendingAlertsCount: number;
  topSummary: InsightEvent[];
  topSummaryLoading: boolean;
  dailyBrief: AiDailyBriefResponse | null;
  dailyBriefLoading: boolean;
  dailyBriefFeedbackLoadingKey: string | null;
  summary: DashboardOverviewResponse | null;
  eventBusyId: string | null;
  dailyReportGenerating: boolean;
  dailyReportReady: boolean;
  workerStatus: WorkerStatus | null;
}

interface Emits {
  (e: "update-alert", alert: AlertLog, status: AlertLog["status"]): void;
  (e: "select-keyword", keywordId: number): void;
  (e: "open-action-center", event: InsightEvent): void;
  (e: "convert-event-to-task", event: InsightEvent): void;
  (e: "update-event-status", event: InsightEvent, status: "FOLLOWED" | "IGNORED"): void;
  (e: "generate-daily-brief"): void;
  (e: "daily-brief-feedback", actionIndex: number, value: AiActionFeedbackValue): void;
  (e: "generate-daily-report"): void;
  (e: "open-monitoring-setup"): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();
const majorEventCount = computed(() => props.topSummary.filter((event) => event.eventLevel === "P0" || event.eventLevel === "P1").length);

function handleUpdateAlert(alert: AlertLog, status: AlertLog["status"]) {
  emit("update-alert", alert, status);
}

function handleSelectKeyword(keywordId: number) {
  emit("select-keyword", keywordId);
}

function handleOpenActionCenter(event: InsightEvent) {
  emit("open-action-center", event);
}

function handleGenerateDailyBrief() {
  emit("generate-daily-brief");
}

function handleConvertEventToTask(event: InsightEvent) {
  emit("convert-event-to-task", event);
}

function handleUpdateEventStatus(event: InsightEvent, status: "FOLLOWED" | "IGNORED") {
  emit("update-event-status", event, status);
}
</script>

<template>
  <section class="overview-shell">
    <div class="overview-context-strip">
      <span class="overview-context-strip__title">今日运营态势</span>
      <span class="overview-context-strip__meta">实时汇总经营指标、风险与待办动作</span>
      <span class="overview-context-strip__spacer"></span>
      <button v-if="keywords.length === 0" class="overview-setup-button" type="button" @click="emit('open-monitoring-setup')">开始监控配置</button>
      <span class="overview-context-strip__metric">
        <BellRing :size="13" aria-hidden="true" />
        关注事件 <strong>{{ topSummary.length }}</strong>
      </span>
      <span class="overview-context-strip__metric">
        <ShieldAlert :size="13" aria-hidden="true" />
        待处理预警 <strong>{{ pendingAlertsCount }}</strong>
      </span>
      <span class="overview-context-strip__metric">
        <SearchCheck :size="13" aria-hidden="true" />
        监控关键词 <strong>{{ keywords.length }}</strong>
      </span>
    </div>
    <OverviewOperationsPanel :summary="summary?.operations ?? null" :major-event-count="majorEventCount" />

    <div class="overview-command-grid">
      <OverviewTopActionsPanel
        :events="topSummary"
        :loading="topSummaryLoading"
        :daily-brief="dailyBrief"
        :daily-brief-loading="dailyBriefLoading"
        :daily-brief-feedback-loading-key="dailyBriefFeedbackLoadingKey"
        :event-busy-id="eventBusyId"
        :daily-report-generating="dailyReportGenerating"
        :daily-report-ready="dailyReportReady"
        @open-asin="handleOpenActionCenter"
        @convert-to-task="handleConvertEventToTask"
        @status="handleUpdateEventStatus"
        @generate-daily-brief="handleGenerateDailyBrief"
        @daily-brief-feedback="(actionIndex, value) => emit('daily-brief-feedback', actionIndex, value)"
        @generate-daily-report="emit('generate-daily-report')"
      />

      <aside class="overview-context-rail" aria-label="运营风险上下文">
        <OverviewAlertsPanel :high-alerts="highAlerts" :pending-alerts-count="pendingAlertsCount" @update-alert="handleUpdateAlert" />
        <OverviewKeywordHealthPanel :keywords="keywords" @select-keyword="handleSelectKeyword" />
      </aside>
    </div>

    <OverviewActivityFeed @open-event="handleOpenActionCenter" />
  </section>
</template>

<style scoped>
.overview-setup-button { background: var(--apple-blue); border: 0; border-radius: var(--radius-control); color: var(--apple-canvas-raised); cursor: pointer; font-size: 12px; min-height: var(--density-button-h); padding: 0 10px; }
</style>
