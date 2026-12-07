import type { Ref } from "vue";
import { storeToRefs } from "pinia";
import type { CollectJob, KeywordMonitor } from "@amazon-monitor/shared";
import { clearRequestCache } from "../api-base";
import { collectApi } from "../api-collect";
import { clearViewCache } from "./app-view-loader";
import { keywordApi } from "../api-keywords";
import type { KeywordDetail } from "../api-types";
import { toErrorMessage } from "../utils/error-message";
import { runErrorHandledTask } from "../utils/run-error-handled-task";
import {
  collectionDateError,
  confirmHistoricalCollection,
  isCollectJobsWaitTimeoutError,
  isHistoricalCollectionDate,
  waitForCollectJobs
} from "./collect-jobs";
import { useKeywordStore } from "../stores/keyword";

interface UseKeywordsOptions {
  date: Ref<string>;
  collecting: Ref<boolean>;
  setAction(message: string): void;
  setError(message: string): void;
  renderKeywordChart(snapshots: KeywordDetail["snapshots"]): Promise<void>;
  loadCurrentView(force?: boolean): Promise<void>;
  collectAllCategories(date: string, confirmHistoricalDate: boolean): Promise<CollectJob[]>;
  refreshCollectionStatus(): Promise<void>;
}

export function useKeywords(options: UseKeywordsOptions) {
  const store = useKeywordStore();
  const { keywords, selectedKeywordId, selectedKeyword, topSnapshots, keywordForm } = storeToRefs(store);

  async function loadKeywords() {
    await store.loadKeywords(options.date.value, options.renderKeywordChart);
  }

  function setKeywords(keywordData: KeywordMonitor[]) {
    store.setKeywords(keywordData);
  }

  async function loadDetail() {
    await store.loadDetail(options.date.value, options.renderKeywordChart);
  }

  async function renderCurrentKeywordChart() {
    await loadDetail();
  }

  async function runCollection(keywordId?: number) {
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

      if (keywordId) {
        const job = await keywordApi.collect({
          keywordId,
          date: targetDate,
          forceRefresh: true,
          confirmHistoricalDate
        });
        const queuedJob = Array.isArray(job) ? job[0] : job;
        if (!queuedJob) {
          throw new Error("关键词采集未创建任务，请前往采集中心查看队列。");
        }
        await options.refreshCollectionStatus();

        try {
          await waitForCollectJobs([queuedJob], {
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

        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        options.setAction(`单关键词采集已完成 (耗时 ${elapsed}s)`);
        clearRequestCache();
        clearViewCache();
        await options.loadCurrentView(true);
      } else {
        const [keywordResult, categoryJobs] = await Promise.all([
          keywordApi.collect({
            date: targetDate,
            forceRefresh: true,
            confirmHistoricalDate
          }),
          options.collectAllCategories(targetDate, confirmHistoricalDate)
        ]);
        const keywordJobs = Array.isArray(keywordResult) ? keywordResult : [keywordResult];
        await options.refreshCollectionStatus();

        const queuedCount = keywordJobs.length + categoryJobs.length;
        options.setAction(
          queuedCount > 0
            ? `全量采集已入队 ${queuedCount} 个任务，将在后台执行；可在采集中心查看进度。`
            : "当前没有启用的关键词或类目，未创建采集任务。"
        );
      }
    } catch (error) {
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      options.setError(`${toErrorMessage(error)} (耗时 ${elapsed}s)`);
    } finally {
      options.collecting.value = false;
    }
  }

  async function createKeyword() {
    await runErrorHandledTask(options.setError, async () => {
      await store.createKeyword(options.date.value);
    });
  }

  async function toggleKeyword(keyword: KeywordMonitor) {
    await runErrorHandledTask(options.setError, async () => {
      await store.toggleKeyword(keyword, options.date.value);
    });
  }

  async function updateKeywordPriority(keyword: KeywordMonitor, priority: KeywordMonitor["priority"]) {
    await runErrorHandledTask(options.setError, async () => {
      await store.updateKeywordPriority(keyword, priority, options.date.value);
      options.setAction(`${keyword.keyword} 优先级已更新为 ${priority}`);
    });
  }

  async function deleteKeyword(keywordId: number) {
    await runErrorHandledTask(options.setError, async () => {
      await store.deleteKeyword(keywordId, options.date.value);
      options.setAction("关键词已删除");
    });
  }

  return {
    keywords,
    selectedKeywordId,
    keywordForm,
    selectedKeyword,
    topSnapshots,
    loadKeywords,
    setKeywords,
    loadDetail,
    renderCurrentKeywordChart,
    runCollection,
    createKeyword,
    toggleKeyword,
    updateKeywordPriority,
    deleteKeyword
  };
}
