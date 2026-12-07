import type { Ref } from "vue";
import type { CategoryMonitor } from "@amazon-monitor/shared";
import { clearRequestCache } from "../api-base";
import { categoryApi } from "../api-categories";
import { collectApi } from "../api-collect";
import { reportsApi } from "../api-reports";
import type { CategoryReportResponse } from "../api-types";
import { toErrorMessage } from "../utils/error-message";
import { runErrorHandledTask } from "../utils/run-error-handled-task";
import {
  collectionDateError,
  confirmHistoricalCollection,
  isCollectJobsWaitTimeoutError,
  isHistoricalCollectionDate,
  waitForCollectJobs
} from "./collect-jobs";
import { clearViewCache } from "./app-view-loader";

interface CategoryIntelligenceStore {
  selectedCategoryId: number | null;
  categoryDataDate: string;
  loadCategories(date: string): Promise<void>;
  loadCategoryDetail(date: string): Promise<void>;
  createCategory(date: string): Promise<void>;
  toggleCategory(category: CategoryMonitor, date: string): Promise<void>;
}

interface UseCategoryIntelligenceActionsOptions {
  store: CategoryIntelligenceStore;
  date: Ref<string>;
  collecting: Ref<boolean>;
  categoryReport: Ref<CategoryReportResponse | null>;
  setAction(message: string): void;
  setError(message: string): void;
  refreshCollectionStatus(): Promise<void>;
}

export function useCategoryIntelligenceActions(options: UseCategoryIntelligenceActionsOptions) {
  async function syncReport() {
    if (options.store.selectedCategoryId) {
      options.categoryReport.value = await reportsApi.category(options.store.categoryDataDate, options.store.selectedCategoryId);
    } else {
      options.categoryReport.value = null;
    }
  }

  async function loadCategories() {
    await options.store.loadCategories(options.date.value);
    await syncReport();
  }

  async function loadCategoryDetail() {
    await options.store.loadCategoryDetail(options.date.value);
    await syncReport();
  }

  async function createCategory() {
    await runErrorHandledTask(options.setError, async () => {
      await options.store.createCategory(options.date.value);
      options.setAction("类目监控已保存");
      await syncReport();
    });
  }

  async function toggleCategory(category: CategoryMonitor) {
    await runErrorHandledTask(options.setError, async () => {
      await options.store.toggleCategory(category, options.date.value);
    });
  }

  async function runCategoryCollection(categoryId?: number) {
    if (options.collecting.value) return;

    const targetDate = options.date.value;
    const dateError = collectionDateError(targetDate);
    if (dateError) {
      options.setError(dateError);
      return;
    }

    options.collecting.value = true;
    const t0 = Date.now();

    try {
      if (!(await confirmHistoricalCollection(targetDate))) return;
      const confirmHistoricalDate = isHistoricalCollectionDate(targetDate);

      // Undefined means the header's "全量采集" action. A concrete id means the
      // single-category action; never fall back to the selected category here.
      if (categoryId === undefined) {
        const jobs = await categoryApi.collectAllCategories({
          date: targetDate,
          forceRefresh: true,
          confirmHistoricalDate
        });
        await options.refreshCollectionStatus();
        options.setAction(
          jobs.length > 0
            ? `${jobs.length} 个类目采集任务已入队，将在后台执行；可在采集中心查看进度。`
            : "当前没有启用的类目，未创建采集任务。"
        );
        return;
      }

      const job = await categoryApi.collectCategory(categoryId, {
        date: targetDate,
        forceRefresh: true,
        confirmHistoricalDate
      });
      await options.refreshCollectionStatus();

      try {
        await waitForCollectJobs([job], {
          getJobStatus: (jobId) => collectApi.collectJob(jobId),
          onPoll: options.refreshCollectionStatus
        });
      } catch (error) {
        if (isCollectJobsWaitTimeoutError(error)) {
          const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
          options.setAction(`已等待 ${elapsed}s，任务仍在后台执行；请前往采集中心查看进度。`);
          return;
        }
        throw error;
      }

      clearRequestCache();
      clearViewCache();
      await options.store.loadCategories(targetDate);
      await syncReport();
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      options.setAction(`类目榜单采集已完成 (耗时 ${elapsed}s)`);
    } catch (error) {
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      options.setError(`${toErrorMessage(error)} (耗时 ${elapsed}s)`);
    } finally {
      options.collecting.value = false;
    }
  }

  return {
    loadCategories,
    loadCategoryDetail,
    createCategory,
    toggleCategory,
    runCategoryCollection
  };
}
