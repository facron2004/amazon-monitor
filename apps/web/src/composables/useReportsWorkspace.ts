import { computed, ref } from "vue";
import { storeToRefs } from "pinia";
import type { AiReportWriterResponse } from "@amazon-monitor/shared";
import type { InsightReportPeriod } from "../api-types";
import { aiApi } from "../api-ai";
import {
  downloadDailyReportExcel,
  downloadDailyReportMarkdown,
  downloadDailyReportPdf,
  downloadPeriodReportMarkdown,
  downloadPeriodReportPdf
} from "../api-reports";
import { useReportsStore } from "../stores/reports";
import { toErrorMessage } from "../utils/error-message";

export type ReportPane = "periodArchive" | "archive" | "insight" | "writer" | "ai" | "daily" | "category";

/**
 * Workspace actions for the reports view: archive generation/selection,
 * period/daily exports, and the Report Writer flow. Owns the pane switch,
 * exporting flags, and error banners so the component stays declarative.
 */
export function useReportsWorkspace(period: () => InsightReportPeriod) {
  const reportsStore = useReportsStore();
  const {
    dailyReport: report,
    periodInsightReport,
    periodArchive,
    archive,
    generating,
    periodGenerating,
    selectingArchive,
    selectingPeriodArchive
  } = storeToRefs(reportsStore);

  const activePane = ref<ReportPane>("periodArchive");
  const dailyExporting = ref(false);
  const periodExporting = ref(false);
  const exportError = ref("");
  const archiveError = ref("");
  const reportWriter = ref<AiReportWriterResponse | null>(null);
  const reportWriterLoading = ref(false);
  const reportWriterError = ref("");

  const dailyReportDate = computed(
    () => report.value?.date || periodInsightReport.value?.endDate || ""
  );

  async function generateDailyArchive(): Promise<void> {
    if (!dailyReportDate.value) return;
    archiveError.value = "";
    try {
      await reportsStore.generateDaily(dailyReportDate.value);
      activePane.value = "archive";
    } catch (error) {
      archiveError.value = toErrorMessage(error);
    }
  }

  async function generatePeriodArchive(): Promise<void> {
    if (!dailyReportDate.value) return;
    archiveError.value = "";
    try {
      await reportsStore.generatePeriod(dailyReportDate.value, period());
      activePane.value = "periodArchive";
    } catch (error) {
      archiveError.value = toErrorMessage(error);
    }
  }

  async function selectArchivedReport(date: string): Promise<void> {
    archiveError.value = "";
    try {
      await reportsStore.selectArchive(date);
      activePane.value = "archive";
    } catch (error) {
      archiveError.value = toErrorMessage(error);
    }
  }

  async function selectPeriodReport(endDate: string): Promise<void> {
    archiveError.value = "";
    try {
      await reportsStore.selectPeriodArchive(endDate, period());
      activePane.value = "periodArchive";
    } catch (error) {
      archiveError.value = toErrorMessage(error);
    }
  }

  async function exportPeriod(format: "markdown" | "pdf"): Promise<void> {
    if (!periodArchive.value) return;
    periodExporting.value = true;
    exportError.value = "";
    try {
      const download = format === "pdf" ? downloadPeriodReportPdf : downloadPeriodReportMarkdown;
      await download(periodArchive.value.endDate, periodArchive.value.period);
    } catch (error) {
      exportError.value = toErrorMessage(error);
    } finally {
      periodExporting.value = false;
    }
  }

  async function exportDaily(format: "markdown" | "pdf" | "excel"): Promise<void> {
    const date = archive.value?.reportDate ?? dailyReportDate.value;
    if (!date) return;
    dailyExporting.value = true;
    exportError.value = "";
    try {
      if (format === "pdf") await downloadDailyReportPdf(date);
      else if (format === "markdown") await downloadDailyReportMarkdown(date);
      else await downloadDailyReportExcel(date);
    } catch (error) {
      exportError.value = toErrorMessage(error);
    } finally {
      dailyExporting.value = false;
    }
  }

  async function requestReportWriter(): Promise<void> {
    if (!dailyReportDate.value) return;
    reportWriterLoading.value = true;
    reportWriterError.value = "";
    activePane.value = "writer";
    try {
      reportWriter.value = await aiApi.createReport(dailyReportDate.value, period());
    } catch (error) {
      reportWriter.value = null;
      reportWriterError.value = toErrorMessage(error);
    } finally {
      reportWriterLoading.value = false;
    }
  }

  function clearErrors(): void {
    archiveError.value = "";
    exportError.value = "";
  }

  return {
    // store state
    report,
    periodInsightReport,
    periodArchive,
    archive,
    generating,
    periodGenerating,
    selectingArchive,
    selectingPeriodArchive,
    // workspace state
    activePane,
    dailyExporting,
    periodExporting,
    exportError,
    archiveError,
    reportWriter,
    reportWriterLoading,
    reportWriterError,
    dailyReportDate,
    // actions
    generateDailyArchive,
    generatePeriodArchive,
    selectArchivedReport,
    selectPeriodReport,
    exportPeriod,
    exportDaily,
    requestReportWriter,
    clearErrors
  };
}
