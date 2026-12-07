<script setup lang="ts">
import { computed, ref } from "vue";
import { storeToRefs } from "pinia";
import {
  ElAlert,
  ElCard,
  ElCol,
  ElRow,
  ElStatistic
} from "element-plus";
import { workflowReportPeriodLabels } from "@amazon-monitor/shared";
import type { InsightReportPeriod } from "../api-types";
import { useReportsStore } from "../stores/reports";
import { useReportsWorkspace, type ReportPane } from "../composables/useReportsWorkspace";
import DailyReportArchivePanel from "./reports/DailyReportArchivePanel.vue";
import DailyReportReadinessPanel from "./reports/DailyReportReadinessPanel.vue";
import PeriodReportArchivePanel from "./reports/PeriodReportArchivePanel.vue";
import ReportChartsPanel from "./reports/ReportChartsPanel.vue";
import ReportReviewOutcomePanel from "./reports/ReportReviewOutcomePanel.vue";
import ReportReviewQueuePanel from "./reports/ReportReviewQueuePanel.vue";
import ReportReaderCard from "./reports/ReportReaderCard.vue";
import ReportSignalSidebar from "./reports/ReportSignalSidebar.vue";
import ReportWorkspaceHeader from "./reports/ReportWorkspaceHeader.vue";
import AgentDataFreshness from "./ai-agents/AgentDataFreshness.vue";
import { useWriteAccess } from "../composables/useWriteAccess";
import ReadOnlyNotice from "./ReadOnlyNotice.vue";

interface Props {
  date: string;
  period: InsightReportPeriod;
}

interface KpiItem {
  label: string;
  value: number;
  detail: string;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  requestAiSummary: [];
  "update:period": [period: InsightReportPeriod];
  navigate: [target: "data-sources" | "logs"];
}>();

const { canWrite } = useWriteAccess("manage_reports");
const reportsStore = useReportsStore();
const {
  categoryReport,
  periodHistory,
  periodHistoryTotal,
  workspaceWarnings,
  history,
  historyTotal
} = storeToRefs(reportsStore);
const {
  report,
  periodInsightReport,
  periodArchive,
  archive,
  generating,
  periodGenerating,
  selectingArchive,
  selectingPeriodArchive,
  activePane,
  dailyExporting,
  periodExporting,
  exportError,
  archiveError,
  reportWriter,
  reportWriterLoading,
  reportWriterError,
  dailyReportDate,
  generateDailyArchive,
  generatePeriodArchive,
  selectArchivedReport,
  selectPeriodReport,
  exportPeriod,
  exportDaily,
  requestReportWriter,
  clearErrors
} = useReportsWorkspace(() => props.period);

const paneOptions: Array<{ value: ReportPane; label: string }> = [
  { value: "periodArchive", label: "周期归档" },
  { value: "archive", label: "归档日报" },
  { value: "writer", label: "Report Writer" },
  { value: "insight", label: "洞察" },
  { value: "ai", label: "AI 摘要" },
  { value: "daily", label: "日报" },
  { value: "category", label: "类目" }
];
const paneKeys = new Set<ReportPane>(paneOptions.map((option) => option.value));

const aiSummary = computed(() => periodInsightReport.value?.aiSummary ?? null);
const hasAiSummaryText = computed(() => Boolean(aiSummary.value?.text));
const reportWindow = computed(() => {
  if (activePane.value === "periodArchive" && periodArchive.value) {
    return `${periodArchive.value.startDate} - ${periodArchive.value.endDate}`;
  }
  const periodReport = periodInsightReport.value;
  return periodReport ? `${periodReport.startDate} - ${periodReport.endDate}` : report.value?.date ?? props.date;
});
const effectiveReportDate = computed(() => props.date || dailyReportDate.value);
const reportLabel = computed(() => (props.period === "monthly" ? "月度" : "周度"));
const summary = computed(() => periodInsightReport.value?.summary ?? null);

const kpis = computed<KpiItem[]>(() => [
  {
    label: "洞察事件",
    value: summary.value?.totalEvents ?? 0,
    detail: `${reportLabel.value}信号量`
  },
  {
    label: "S/A 级信号",
    value: summary.value?.sLevelCount ?? 0,
    detail: `${summary.value?.aLevelCount ?? 0} 个 A 级机会`
  },
  {
    label: "核心风险",
    value: summary.value?.coreRiskCount ?? 0,
    detail: `${summary.value?.newBreakoutCount ?? 0} 个突破事件`
  },
  {
    label: "待复盘",
    value: summary.value?.reviewDueCount ?? 0,
    detail: `已复盘 ${summary.value?.reviewedCount ?? 0}，逾期 ${summary.value?.overdueReviewDueCount ?? 0}`
  }
]);

const markdown = computed(() => {
  if (activePane.value === "periodArchive") {
    return periodArchive.value?.markdown
      ?? `尚未生成该窗口的${workflowReportPeriodLabels[props.period]}。`;
  }
  if (activePane.value === "archive") {
    return archive.value?.markdown ?? "尚未生成该日期的归档日报。请点击“生成日报”保存一份可追溯版本。";
  }
  if (activePane.value === "writer") {
    return reportWriter.value?.markdown ?? (reportWriterError.value || "Run Report Writer to create an approval-gated operations report.");
  }
  if (activePane.value === "ai") {
    return aiSummary.value?.text ?? aiSummary.value?.error ?? "尚未为本报告生成 AI 摘要。";
  }
  if (activePane.value === "daily") {
    return report.value?.markdown ?? "暂无关键词日报。";
  }
  if (activePane.value === "category") {
    return categoryReport.value?.markdown ?? "暂无类目报告。";
  }
  return periodInsightReport.value?.markdown ?? `暂无${props.period === "monthly" ? "月" : "周"}度洞察报告。`;
});

const showAiStatus = computed(() => activePane.value === "writer" || activePane.value === "ai");

const aiStatus = computed(() => {
  if (activePane.value === "writer") {
    if (reportWriter.value) {
      return {
        type: "success" as const,
        title: `Report Writer generated (${reportWriter.value.run.model})`
      };
    }
    if (reportWriterError.value) {
      return {
        type: "error" as const,
        title: `Report Writer failed: ${reportWriterError.value}`
      };
    }
    return {
      type: "info" as const,
      title: "Report Writer has not generated a report for this window."
    };
  }
  if (aiSummary.value?.status === "generated") {
    return {
      type: "success" as const,
      title: `AI 摘要已生成（${aiSummary.value.model}）`
    };
  }
  if (aiSummary.value?.status === "failed") {
    return {
      type: "error" as const,
      title: `AI 摘要生成失败：${aiSummary.value.error}`
    };
  }
  if (aiSummary.value?.status === "disabled") {
    return {
      type: "info" as const,
      title: `AI 摘要已禁用：${aiSummary.value.error}`
    };
  }
  return {
    type: "info" as const,
    title: "尚未请求 AI 摘要。"
  };
});

function requestAiSummary(): void {
  if (!canWrite.value) return;
  emit("requestAiSummary");
  activePane.value = "ai";
}

async function runReportWriter(): Promise<void> {
  if (!canWrite.value) return;
  await requestReportWriter();
}

async function runGenerateDailyArchive(): Promise<void> {
  if (!canWrite.value) return;
  await generateDailyArchive();
}

async function runGeneratePeriodArchive(): Promise<void> {
  if (!canWrite.value) return;
  await generatePeriodArchive();
}

function selectPane(value: string): void {
  if (paneKeys.has(value as ReportPane)) {
    activePane.value = value as ReportPane;
  }
}

</script>

<template>
  <section class="reports-view">
    <ReportWorkspaceHeader
      :period="period"
      :report-window="reportWindow"
      :can-write="canWrite"
      :date-available="Boolean(effectiveReportDate)"
      :period-archive-current="periodArchive?.endDate === effectiveReportDate"
      :daily-archive-current="archive?.reportDate === effectiveReportDate"
      :period-archive-available="Boolean(periodArchive)"
      :daily-archive-available="Boolean(archive)"
      :period-generating="periodGenerating"
      :daily-generating="generating"
      :period-exporting="periodExporting"
      :daily-exporting="dailyExporting"
      @update:period="emit('update:period', $event)"
      @generate-period="runGeneratePeriodArchive"
      @export-period="exportPeriod"
      @generate-daily="runGenerateDailyArchive"
      @export-daily="exportDaily"
    />

    <ReadOnlyNotice v-if="!canWrite" />

    <ElAlert
      v-if="workspaceWarnings.length"
      type="warning"
      show-icon
      :closable="false"
      :title="`${workspaceWarnings.length} 个报告面板暂时不可用，已保留其他可用内容`"
    >
      <ul class="report-load-warnings">
        <li v-for="warning in workspaceWarnings" :key="warning">{{ warning }}</li>
      </ul>
    </ElAlert>

    <ElAlert
      v-if="archiveError || exportError"
      :title="archiveError || exportError"
      type="error"
      show-icon
      @close="clearErrors"
    />

    <ElAlert
      v-if="activePane === 'ai'"
      title="外部数据共享提示"
      type="warning"
      show-icon
    >
      AI 摘要仅在服务端显式启用后请求外部模型；请求最多包含本周期摘要、8 条 Top 事件（含 ASIN、品牌和证据摘要）及 6 条 Top 品牌信号。请先完成数据共享评审。
    </ElAlert>

    <ElRow :gutter="12" class="report-kpis">
      <ElCol v-for="item in kpis" :key="item.label" :xs="24" :sm="12" :lg="6">
        <ElCard class="report-kpi" shadow="never">
          <ElStatistic :title="item.label" :value="item.value" />
          <span>{{ item.detail }}</span>
        </ElCard>
      </ElCol>
    </ElRow>

    <section class="report-grid">
      <aside class="report-side">
        <PeriodReportArchivePanel
          :period="period"
          :history="periodHistory"
          :history-total="periodHistoryTotal"
          :active-report="periodArchive"
          :loading="selectingPeriodArchive"
          @select="selectPeriodReport"
        />

        <DailyReportArchivePanel
          :history="history"
          :history-total="historyTotal"
          :active-report="archive"
          :loading="selectingArchive"
          @select="selectArchivedReport"
        />

        <DailyReportReadinessPanel @navigate="emit('navigate', $event)" />

        <ReportSignalSidebar :report="periodInsightReport" />

        <ReportReviewQueuePanel
          :events="periodInsightReport?.reviewDueEvents ?? []"
          :current-date="periodInsightReport?.endDate ?? effectiveReportDate"
        />

        <ReportReviewOutcomePanel :events="periodInsightReport?.reviewedEvents ?? []" />
      </aside>

      <main class="report-main">
        <ReportChartsPanel :report="periodInsightReport" :report-label="reportLabel" />

        <AgentDataFreshness
          v-if="activePane === 'writer' && reportWriter?.output.dataFreshness"
          :freshness="reportWriter.output.dataFreshness"
        />
        <ReportReaderCard
          :model-value="activePane"
          :options="paneOptions"
          :markdown="markdown"
          :show-ai-status="showAiStatus"
          :ai-status="aiStatus"
          :report-writer-loading="reportWriterLoading"
          :report-writer-disabled="!canWrite || !effectiveReportDate"
          :ai-disabled="!canWrite || !periodInsightReport"
          :has-ai-summary="hasAiSummaryText"
          @update:model-value="selectPane"
          @request-report-writer="runReportWriter"
          @request-ai-summary="requestAiSummary"
        />
      </main>
    </section>
  </section>
</template>

<style scoped src="../styles/reports.css"></style>
