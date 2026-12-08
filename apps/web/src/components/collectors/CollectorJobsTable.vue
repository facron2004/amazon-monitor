<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { ElButton, ElInput, ElMessage, ElOption, ElPagination, ElSelect } from "element-plus";
import { Ban, FilterX, RotateCcw, Search } from "@lucide/vue";
import type { CollectJob } from "@amazon-monitor/shared";
import type { CollectorTaskLog } from "../../api-types";
import { useCollectorsStore } from "../../stores/collectors";
import { useWriteAccess } from "../../composables/useWriteAccess";
import { confirmAction } from "../../utils/confirm-action";
import { formatLocalDateTime } from "../../utils/formatters";
import { cleanCollectorError } from "../../utils/collector-error-display";
import {
  collectorErrorCategoryLabel,
  collectorErrorCategoryTone,
  collectorJobStatusLabels,
  collectorMaxQueueRetries,
  collectorTaskTypeLabels,
  formatCollectorDuration,
  matchCollectorLog,
  reviewVocEvidence,
  type CollectorCatalog
} from "../../utils/collector-display";

const store = useCollectorsStore();
const {
  filteredJobs,
  jobs,
  jobsTotal,
  jobsLimit,
  jobsOffset,
  jobActionBusyId,
  limits,
  logs,
  keywords,
  categories,
  products,
  taskTypeFilter,
  statusFilter,
  sort,
  query,
  loading,
  refreshing,
  loadedAt,
  refreshFailed
} = storeToRefs(store);
const { canWrite } = useWriteAccess("manage_collection");
const actionError = ref("");
const actionBusy = ref(false);

const catalog = computed<CollectorCatalog>(() => ({
  keywords: keywords.value,
  categories: categories.value,
  products: products.value
}));

const jobsPageCount = computed(() => Math.max(1, Math.ceil(jobsTotal.value / jobsLimit.value)));
const jobsPage = computed(() => Math.floor(jobsOffset.value / jobsLimit.value) + 1);
const pagedJobs = computed(() => filteredJobs.value);

async function applyFilters(): Promise<void> {
  try { await store.goToJobsPage(1); }
  catch { /* the store exposes the request error */ }
}

watch(() => [taskTypeFilter.value, statusFilter.value, sort.value] as const, () => { void applyFilters(); });
watch(query, () => {
  window.clearTimeout(queryTimer);
  queryTimer = window.setTimeout(() => { void applyFilters(); }, 300);
});
let queryTimer = 0;
onUnmounted(() => window.clearTimeout(queryTimer));

async function changeJobsPage(page: number): Promise<void> {
  try { await store.goToJobsPage(page); }
  catch { /* the store exposes the request error */ }
}

async function runJobAction(job: CollectJob, action: "cancel" | "retry"): Promise<void> {
  if (!canWrite.value || actionBusy.value) return;
  if (action === "cancel" && job.status === "processing") {
    const confirmed = await confirmAction("取消会撤销当前执行租约，正在进行的页面工作会停止，且不会提交迟到结果。", {
      title: `取消任务 #${job.id}`,
      confirmLabel: "确认取消"
    });
    if (!confirmed) return;
  }
  actionBusy.value = true;
  actionError.value = "";
  try {
    const updated = action === "cancel" ? await store.cancelJob(job.id) : await store.retryJob(job.id);
    ElMessage.success(action === "cancel" ? "任务已取消。" : `已创建重试任务 #${updated.id}。`);
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    actionBusy.value = false;
  }
}

interface JobRowEvidence {
  evidence: ReturnType<typeof reviewVocEvidence>;
  hasLog: boolean;
  errorCategory: string | null;
}

const maxRetries = computed(() => collectorMaxQueueRetries(limits.value));

const jobEvidence = computed(() => {
  const rows = new Map<number, JobRowEvidence>();
  const retryLimit = maxRetries.value;
  for (const job of pagedJobs.value) {
    const matched: CollectorTaskLog | null = matchCollectorLog(job, logs.value, catalog.value);
    const jobErrorCategory =
      "errorCategory" in job && typeof job.errorCategory === "string" ? job.errorCategory.trim() : "";
    const errorCategory = jobErrorCategory || matched?.errorCategory?.trim() || null;
    rows.set(job.id, {
      evidence: reviewVocEvidence(job, catalog.value, matched, Date.now(), retryLimit),
      hasLog: matched !== null,
      errorCategory
    });
  }
  return rows;
});

const emptyMessage = computed(() => {
  if (loading.value && !loadedAt.value) return "正在读取任务队列...";
  if (refreshFailed.value && jobs.value.length === 0) return "队列刷新失败，当前没有可展示的任务。请重试刷新。";
  if (jobs.value.length === 0) return "队列为空。选择采集范围并点击「运行采集」后，任务会显示在这里。";
  return "没有符合当前筛选的任务。清除筛选或改用其他条件。";
});
</script>

<template>
  <section class="panel collector-table-panel" :aria-busy="refreshing">
    <header class="collector-section-head collector-table-head">
      <div>
        <p class="eyebrow">队列</p>
        <h3>任务队列</h3>
        <span v-if="refreshing" class="collector-refresh-note" role="status">正在刷新队列...</span>
        <span v-else-if="refreshFailed" class="collector-refresh-note is-failed" role="status">刷新失败，下面仍是上次成功读到的队列。</span>
        <span v-else-if="loadedAt" class="collector-refresh-note">队列已更新 {{ formatLocalDateTime(loadedAt) }}</span>
        <span v-else class="collector-refresh-note">队列尚未刷新</span>
      </div>
      <div class="collector-filters">
        <ElInput v-model="query" clearable placeholder="任务 ID、目标或错误" class="collector-search">
          <template #prefix><Search :size="14" /></template>
        </ElInput>
        <ElSelect v-model="taskTypeFilter" aria-label="采集类型" class="collector-filter-select">
          <ElOption label="全部类型" value="all" />
          <ElOption label="关键词" value="keyword" />
          <ElOption label="类目榜单" value="category" />
          <ElOption label="数据源同步" value="data_source_sync" />
          <ElOption label="Review VOC" value="review_voc" />
          <ElOption label="竞品评论" value="competitor_voc" />
        </ElSelect>
        <ElSelect v-model="statusFilter" aria-label="任务状态" class="collector-filter-select">
          <ElOption label="全部状态" value="all" />
          <ElOption label="等待中" value="pending" />
          <ElOption label="采集中" value="processing" />
          <ElOption label="已完成" value="completed" />
          <ElOption label="失败" value="failed" />
          <ElOption label="已取消" value="cancelled" />
        </ElSelect>
        <ElSelect v-model="sort" aria-label="排序方式" class="collector-filter-select">
          <ElOption label="最新入队" value="newest" />
          <ElOption label="最早入队" value="oldest" />
          <ElOption label="失败优先" value="failures" />
        </ElSelect>
        <ElButton title="清除筛选" aria-label="清除筛选" @click="store.clearFilters"><FilterX :size="15" /></ElButton>
      </div>
    </header>

    <p v-if="actionError" class="collector-job-action-error" role="alert">{{ actionError }}</p>

    <div v-if="filteredJobs.length" class="table-wrap collector-table-wrap">
      <table>
        <thead>
          <tr>
            <th>任务</th><th>类型</th><th>目标</th><th>页数</th><th>业务日期</th><th>入队时间</th><th>耗时</th><th>重试</th><th>下次尝试</th><th>状态</th><th>失败原因</th><th>可否重试</th><th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="job in pagedJobs" :key="job.id">
            <td class="collector-sticky-cell"><strong>#{{ job.id }}</strong></td>
            <td>{{ collectorTaskTypeLabels[job.taskType] }}</td>
            <td class="collector-target-cell">
              <strong>{{ jobEvidence.get(job.id)?.evidence.target.label }}</strong>
              <span>{{ jobEvidence.get(job.id)?.evidence.target.detail }}</span>
            </td>
            <td>{{ (job.taskType === "review_voc" || job.taskType === "competitor_voc" || jobEvidence.get(job.id)?.hasLog) ? jobEvidence.get(job.id)?.evidence.pages : "-" }}</td>
            <td>{{ job.date }}</td>
            <td>{{ formatLocalDateTime(job.createdAt) }}</td>
            <td>{{ formatCollectorDuration(job.startedAt, job.completedAt) }}</td>
            <td>{{ job.retryCount }}</td>
            <td>{{ job.nextAttemptAt ? formatLocalDateTime(job.nextAttemptAt) : "-" }}</td>
            <td><span :class="['collector-status', `is-${job.status}`]">{{ collectorJobStatusLabels[job.status] }}</span></td>
            <td class="collector-error-cell">
              <div class="collector-error-cell-inner">
                <span
                  v-if="jobEvidence.get(job.id)?.errorCategory"
                  :class="['ap-pill', 'collector-category-pill', `collector-pill--${collectorErrorCategoryTone(jobEvidence.get(job.id)?.errorCategory)}`]"
                >{{ collectorErrorCategoryLabel(jobEvidence.get(job.id)?.errorCategory) }}</span>
                <span class="collector-error-text" :title="cleanCollectorError(jobEvidence.get(job.id)?.evidence.failure) || undefined">
                  {{ cleanCollectorError(jobEvidence.get(job.id)?.evidence.failure) || "-" }}
                </span>
              </div>
            </td>
            <td>
              <span
                :class="['collector-retry', jobEvidence.get(job.id)?.evidence.retryable === true ? 'is-yes' : jobEvidence.get(job.id)?.evidence.retryable === false ? 'is-no' : 'is-unknown']"
              >{{ jobEvidence.get(job.id)?.evidence.retry ?? "-" }}</span>
            </td>
            <td class="collector-job-actions">
              <ElButton v-if="job.status === 'pending' || job.status === 'processing'" text size="small" type="warning" :loading="actionBusy && jobActionBusyId === job.id" :disabled="!canWrite || (actionBusy && jobActionBusyId !== job.id)" :aria-label="`取消任务 ${job.id}`" @click="runJobAction(job, 'cancel')"><Ban :size="14" />取消</ElButton>
              <ElButton v-else-if="job.status === 'failed' || job.status === 'cancelled'" text size="small" :loading="actionBusy && jobActionBusyId === job.id" :disabled="!canWrite || (actionBusy && jobActionBusyId !== job.id)" :aria-label="`重试任务 ${job.id}`" @click="runJobAction(job, 'retry')"><RotateCcw :size="14" />重试</ElButton>
              <span v-else>-</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else class="empty-state collector-empty-state" role="status">
      <p>{{ emptyMessage }}</p>
    </div>
    <footer v-if="jobsTotal > jobsLimit" class="collector-log-pagination">
      <span>当前 {{ pagedJobs.length }} 条 · 共 {{ jobsTotal }} 条</span>
      <ElPagination
        size="small"
        background
        layout="prev, pager, next"
        :current-page="jobsPage"
        :page-size="jobsLimit"
        :total="jobsTotal"
        :page-count="jobsPageCount"
        @current-change="changeJobsPage"
      />
    </footer>
  </section>
</template>

<style scoped>
.collector-job-actions { white-space: nowrap; }
.collector-job-action-error { color: var(--apple-red-text); font-size: 12px; margin: 8px 0; }
.collector-error-cell-inner {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.collector-error-cell .collector-category-pill {
  display: inline-flex;
  flex: 0 0 auto;
  white-space: nowrap;
}
.collector-error-cell .collector-error-text {
  min-width: 0;
  flex: 1;
}
.collector-pill--danger {
  color: var(--apple-red-text);
  background: var(--apple-red-tint);
  border-color: var(--apple-red-border);
}
.collector-pill--warning {
  color: var(--apple-orange-text);
  background: var(--apple-orange-tint);
  border-color: var(--apple-orange-border);
}
.collector-pill--info {
  color: var(--color-info-text);
  background: var(--apple-blue-tint);
  border-color: var(--apple-blue-border);
}
.collector-pill--neutral {
  color: var(--apple-label-secondary);
  background: var(--apple-fill-tertiary);
  border-color: var(--apple-separator);
}
</style>
