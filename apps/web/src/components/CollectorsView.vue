<script setup lang="ts">
import { onMounted, ref } from "vue";
import { storeToRefs } from "pinia";
import { ElButton, ElMessage, ElOption, ElSelect } from "element-plus";
import { AlertTriangle, Play, RefreshCw } from "@lucide/vue";
import type { CollectorRunTaskType } from "../api-collect";
import { useCollectorsStore } from "../stores/collectors";
import CollectorHealthPanel from "./collectors/CollectorHealthPanel.vue";
import CollectorJobsTable from "./collectors/CollectorJobsTable.vue";
import CollectorTaskLogs from "./collectors/CollectorTaskLogs.vue";
import DetailRetryCooldownPanel from "./collectors/DetailRetryCooldownPanel.vue";
import { useWriteAccess } from "../composables/useWriteAccess";
import {
  collectionDateError,
  confirmHistoricalCollection,
  isHistoricalCollectionDate
} from "../composables/collect-jobs";
import { summarizeCollectorError } from "../utils/collector-error-display";
import ReadOnlyNotice from "./ReadOnlyNotice.vue";

const props = defineProps<{ date: string }>();

const store = useCollectorsStore();
const { canWrite } = useWriteAccess("manage_collection");
const { refreshing, running, error, failedJobs, failedJobCount, loadedAt, refreshFailed } = storeToRefs(store);
const runTaskType = ref<CollectorRunTaskType>("all");
/** True while the historical-date confirmation dialog owns the click. */
const confirming = ref(false);

onMounted(() => {
  void refresh();
});

async function refresh(): Promise<void> {
  if (refreshing.value) return;
  try {
    await store.fetchCenter();
    if (refreshFailed.value) {
      ElMessage.error(error.value || "采集队列刷新失败");
    }
  } catch (cause) {
    ElMessage.error(cause instanceof Error ? cause.message : String(cause));
  }
}

async function runCollection(): Promise<void> {
  if (!canWrite.value || running.value || confirming.value) return;

  const targetDate = props.date;
  const dateError = collectionDateError(targetDate);
  if (dateError) {
    ElMessage.error(dateError);
    return;
  }

  confirming.value = true;
  try {
    if (!(await confirmHistoricalCollection(targetDate))) return;
    if (running.value) return;

    const jobs = await store.runCollection({
      taskType: runTaskType.value,
      date: targetDate,
      forceRefresh: true,
      confirmHistoricalDate: isHistoricalCollectionDate(targetDate)
    });
    if (jobs.length === 0) {
      ElMessage.warning("当前范围没有已启用的采集目标。");
      return;
    }
    ElMessage.success(`${jobs.length} 个采集任务已入队，将在后台执行。`);
  } catch (cause) {
    ElMessage.error(cause instanceof Error ? cause.message : String(cause));
  } finally {
    confirming.value = false;
  }
}

async function showFailures(): Promise<void> {
  store.statusFilter = "failed";
  store.sort = "failures";
  try { await store.goToJobsPage(1); }
  catch (cause) { ElMessage.error(cause instanceof Error ? cause.message : String(cause)); }
}
</script>

<template>
  <section class="view collectors-view">
    <header class="panel collectors-toolbar">
      <div class="collectors-heading">
        <p class="eyebrow">采集控制</p>
        <h2>采集中心</h2>
        <span>统一查看 Worker、队列、新鲜度和失败证据，并按运营范围发起数据更新。</span>
      </div>
      <div class="collectors-actions">
        <ElSelect v-model="runTaskType" aria-label="运行范围" class="collector-run-select">
          <ElOption label="全部采集" value="all" />
          <ElOption label="仅关键词" value="keyword" />
          <ElOption label="仅类目榜单" value="category" />
          <ElOption label="仅 Review VOC" value="review_voc" />
          <ElOption label="仅竞品评论" value="competitor_voc" />
        </ElSelect>
        <ElButton :loading="refreshing" :disabled="refreshing" title="刷新采集中心" @click="refresh">
          <template #icon><RefreshCw :size="15" /></template>
          {{ refreshing ? "刷新中" : "刷新" }}
        </ElButton>
        <ElButton
          type="primary"
          :loading="running || confirming"
          :disabled="!canWrite || running || confirming"
          @click="runCollection"
        >
          <template #icon><Play :size="15" /></template>
          {{ confirming ? "等待确认" : running ? "正在入队" : "运行采集" }}
        </ElButton>
      </div>
    </header>

    <ReadOnlyNotice v-if="!canWrite" />

    <div v-if="refreshFailed && error" class="collector-error-banner" role="alert">
      <AlertTriangle :size="18" />
      <div>
        <strong>{{ loadedAt ? "采集队列刷新失败，显示的是上次结果" : "采集队列尚未刷新成功" }}</strong>
        <span>{{ error }}</span>
      </div>
      <ElButton size="small" :loading="refreshing" :disabled="refreshing" @click="refresh">重试刷新</ElButton>
    </div>

    <CollectorHealthPanel />

    <div v-if="failedJobCount" class="collector-attention-banner">
      <AlertTriangle :size="18" />
      <div>
        <strong>{{ failedJobCount }} 个失败任务需要处理</strong>
        <span>{{ failedJobs.length ? `当前页最近失败 #${failedJobs[0].id}：${summarizeCollectorError(failedJobs[0].errorMessage) || "未记录错误原因，请检查 Worker 日志。"}` : "点击“只看失败”加载完整失败队列；行内可直接重试。" }}</span>
      </div>
      <ElButton size="small" @click="showFailures">只看失败</ElButton>
    </div>

    <CollectorJobsTable />
    <CollectorTaskLogs />
    <DetailRetryCooldownPanel />
  </section>
</template>

<style src="../styles/collectors.css"></style>
