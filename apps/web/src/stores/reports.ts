import { defineStore } from "pinia";
import type {
  DailyReportArchive,
  DailyReportReadiness,
  PeriodReportArchive,
  WorkflowReportPeriod
} from "@amazon-monitor/shared";
import { reportsApi } from "../api-reports";
import type {
  CategoryReportResponse,
  DailyReportResponse,
  InsightReportPeriod,
  PeriodInsightReportResponse
} from "../api-types";
import { createResponseSequence } from "../utils/latest-response";

/**
 * The weekly/monthly switch refetches three period-scoped reads. Two switches in
 * quick succession leave two responses in flight, and the late (stale) one used
 * to win — the whole period block (insight report + archive + history) rolled
 * one period back. Only the newest `loadPeriodWorkspace` may commit state.
 */
const periodWorkspaceSequence = createResponseSequence();

export const useReportsStore = defineStore("reports", {
  state: () => ({
    dailyReport: null as DailyReportResponse | null,
    categoryReport: null as CategoryReportResponse | null,
    periodInsightReport: null as PeriodInsightReportResponse | null,
    archive: null as DailyReportArchive | null,
    readiness: null as DailyReportReadiness | null,
    history: [] as DailyReportArchive[],
    historyTotal: 0,
    periodArchive: null as PeriodReportArchive | null,
    periodHistory: [] as PeriodReportArchive[],
    periodHistoryTotal: 0,
    generating: false,
    periodGenerating: false,
    selectingArchive: false,
    selectingPeriodArchive: false,
    readinessLoading: false,
    workspaceWarnings: [] as string[]
  }),
  actions: {
    async loadArchive(date: string, signal?: AbortSignal) {
      this.archive = await reportsApi.archive(date, signal);
    },

    async loadWorkspace(date: string, period: InsightReportPeriod = "weekly", signal?: AbortSignal) {
      this.readinessLoading = true;
      try {
        const labels = ["关键词日报", "类目报告", "周期洞察", "日报归档", "数据就绪度", "日报历史", "周期归档", "周期历史"];
        const results = await Promise.allSettled([
          reportsApi.daily(date, undefined, signal),
          reportsApi.category(date, undefined, signal),
          reportsApi.periodInsight({ date, period }, signal),
          reportsApi.archive(date, signal),
          reportsApi.readiness(date, signal),
          reportsApi.history(30, 0, signal),
          reportsApi.periodArchive(date, period, signal),
          reportsApi.periodHistory(period, 30, 0, signal)
        ]);
        const [dailyReport, categoryReport, periodInsightReport, archive, readiness, history, periodArchive, periodHistory] = results;
        const coreResults = [dailyReport, categoryReport, periodInsightReport, archive, periodArchive];
        if (coreResults.every((result) => result.status === "rejected")) {
          const first = coreResults[0] as PromiseRejectedResult;
          throw first.reason instanceof Error ? first.reason : new Error(String(first.reason));
        }
        this.workspaceWarnings = results.flatMap((result, index) => {
          if (result.status === "fulfilled") return [];
          const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
          return [`${labels[index]}加载失败：${reason}`];
        });
        this.dailyReport = dailyReport.status === "fulfilled" ? dailyReport.value : null;
        this.categoryReport = categoryReport.status === "fulfilled" ? categoryReport.value : null;
        this.periodInsightReport = periodInsightReport.status === "fulfilled" ? periodInsightReport.value : null;
        this.archive = archive.status === "fulfilled" ? archive.value : null;
        this.readiness = readiness.status === "fulfilled" ? readiness.value : null;
        this.history = history.status === "fulfilled" ? history.value.items : [];
        this.historyTotal = history.status === "fulfilled" ? history.value.total : 0;
        this.periodArchive = periodArchive.status === "fulfilled" ? periodArchive.value : null;
        this.periodHistory = periodHistory.status === "fulfilled" ? periodHistory.value.items : [];
        this.periodHistoryTotal = periodHistory.status === "fulfilled" ? periodHistory.value.total : 0;
      } finally {
        this.readinessLoading = false;
      }
    },

    async loadPeriodInsightReport(date: string, period: InsightReportPeriod, includeAiSummary = false) {
      this.periodInsightReport = await reportsApi.periodInsight({ date, period, includeAiSummary });
    },

    async loadPeriodWorkspace(date: string, period: WorkflowReportPeriod) {
      const token = periodWorkspaceSequence.begin();
      const [periodInsightReport, archive, history] = await Promise.allSettled([
        reportsApi.periodInsight({ date, period }),
        reportsApi.periodArchive(date, period),
        reportsApi.periodHistory(period)
      ]);
      if (periodInsightReport.status === "rejected") {
        throw periodInsightReport.reason instanceof Error ? periodInsightReport.reason : new Error(String(periodInsightReport.reason));
      }
      // A newer switch already owns the panel; drop this whole response instead
      // of rolling archive/history back to a period the user has left.
      if (!periodWorkspaceSequence.isCurrent(token)) return;
      this.workspaceWarnings = [archive, history].flatMap((result, index) => {
        if (result.status === "fulfilled") return [];
        const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
        return [`${index === 0 ? "周期归档" : "周期历史"}加载失败：${reason}`];
      });
      this.periodInsightReport = periodInsightReport.value;
      this.periodArchive = archive.status === "fulfilled" ? archive.value : null;
      this.periodHistory = history.status === "fulfilled" ? history.value.items : [];
      this.periodHistoryTotal = history.status === "fulfilled" ? history.value.total : 0;
    },

    async generateDaily(date: string) {
      this.generating = true;
      this.readinessLoading = true;
      try {
        const generated = await reportsApi.generateDaily(date);
        const [readiness, history] = await Promise.all([
          reportsApi.readiness(date),
          reportsApi.history(30, 0)
        ]);
        this.archive = generated;
        this.readiness = readiness;
        this.history = history.items;
        this.historyTotal = history.total;
        return generated;
      } finally {
        this.generating = false;
        this.readinessLoading = false;
      }
    },

    async selectArchive(date: string) {
      this.selectingArchive = true;
      this.readinessLoading = true;
      try {
        const [archive, readiness] = await Promise.all([
          reportsApi.archive(date),
          reportsApi.readiness(date)
        ]);
        this.archive = archive;
        this.readiness = readiness;
      } finally {
        this.selectingArchive = false;
        this.readinessLoading = false;
      }
    },

    async generatePeriod(endDate: string, period: WorkflowReportPeriod) {
      this.periodGenerating = true;
      try {
        const generated = await reportsApi.generatePeriod(endDate, period);
        const history = await reportsApi.periodHistory(period);
        this.periodArchive = generated;
        this.periodHistory = history.items;
        this.periodHistoryTotal = history.total;
        return generated;
      } finally {
        this.periodGenerating = false;
      }
    },

    async selectPeriodArchive(endDate: string, period: WorkflowReportPeriod) {
      this.selectingPeriodArchive = true;
      try {
        this.periodArchive = await reportsApi.periodArchive(endDate, period);
      } finally {
        this.selectingPeriodArchive = false;
      }
    }
  }
});
