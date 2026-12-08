<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { storeToRefs } from "pinia";
import { ElButton, ElMessage, ElPagination } from "element-plus";
import { collectApi } from "../../api-collect";
import { useWriteAccess } from "../../composables/useWriteAccess";
import { useCollectorsStore } from "../../stores/collectors";
import { formatLocalDateTime, statusText } from "../../utils/formatters";
import { cleanCollectorError } from "../../utils/collector-error-display";
import {
  collectorDetailShareWarning,
  collectorErrorCategoryLabel,
  collectorErrorCategoryTone,
  collectorLogPhaseTitle,
  collectorLogTargetLabel,
  collectorMaxQueueRetries,
  collectorTrendSummary,
  collectorTypeLabel,
  reviewCriticalPassSummary
} from "../../utils/collector-display";
import type { CollectorTaskLog } from "../../api-types";

const store = useCollectorsStore();
const { canWrite } = useWriteAccess("manage_collection");
const pruning = ref(false);
const { logs, logsTotal, logsLimit, logsCurrentPage, loading, logsLoading, loadedAt, error, durationTrend, reviewCriticalStats, limits } = storeToRefs(store);

const maxRetries = computed(() => collectorMaxQueueRetries(limits.value));

function logErrorCategory(log: CollectorTaskLog): string | null {
  return log.errorCategory?.trim() || null;
}

function logDuration(startTime: string, endTime: string | null): string {
  const startMs = new Date(startTime).getTime();
  const endMs = endTime ? new Date(endTime).getTime() : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return "-";
  const elapsed = endMs - startMs;
  if (elapsed < 1_000) return `${Math.round(elapsed)}ms`;
  if (elapsed < 60_000) return `${Math.round(elapsed / 1_000)} 秒`;
  return `${Math.floor(elapsed / 60_000)} 分钟`;
}

/** Tooltip for the duration cell: how much of the job went to SERP vs detail pages. */
function logPhaseTitle(log: CollectorTaskLog): string | undefined {
  return collectorLogPhaseTitle(log);
}

const trendSummary = computed(() => collectorTrendSummary(durationTrend.value));
const detailShareWarning = computed(() => collectorDetailShareWarning(durationTrend.value));
const reviewStatsSummary = computed(() => reviewCriticalPassSummary(reviewCriticalStats.value));

async function pruneScreenshots(): Promise<void> {
  if (!canWrite.value || pruning.value) return;
  pruning.value = true;
  try {
    const result = await collectApi.pruneScreenshots(14);
    const freed = result.freedBytes >= 1024 * 1024
      ? `${(result.freedBytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.round(result.freedBytes / 1024)} KB`;
    ElMessage.success(`已清理 ${result.deleted} 张截图（${freed}）`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : "清理截图失败");
  } finally {
    pruning.value = false;
  }
}

async function pruneLogs(): Promise<void> {
  if (!canWrite.value || pruning.value) return;
  pruning.value = true;
  try {
    const result = await collectApi.pruneTaskLogs(90);
    ElMessage.success(`已清理 ${result.deleted} 条 90 天前的执行明细`);
    await store.fetchCenter();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : "清理执行明细失败");
  } finally {
    pruning.value = false;
  }
}

onMounted(() => {
  void store.loadDurationTrend();
});

const logEmptyMessage = computed(() => {
  if ((loading.value || logsLoading.value) && !loadedAt.value) return "正在读取执行明细...";
  if (error.value && logs.value.length === 0) return "执行明细刷新失败。请重试刷新后再查看页数和错误。";
  return "暂无执行明细。采集完成后，这里会留下目标、页数、耗时和错误。";
});
</script>

<template>
  <section class="panel collector-table-panel">
    <header class="collector-section-head">
      <div>
        <p class="eyebrow">执行明细</p>
        <h3>执行明细</h3>
      </div>
      <span v-if="trendSummary" class="collector-trend-summary" :title="trendSummary.title">{{ trendSummary.label }}</span>
      <span v-if="detailShareWarning" class="collector-trend-summary is-warning">{{ detailShareWarning }}</span>
      <span v-if="reviewStatsSummary" class="collector-trend-summary" :title="reviewStatsSummary.title">{{ reviewStatsSummary.label }}</span>
      <span>第 {{ logsCurrentPage }} 页 · 共 {{ logsTotal }} 条执行明细</span>
      <ElButton v-if="canWrite" size="small" :loading="pruning" @click="pruneLogs">清理 90 天前</ElButton>
      <ElButton v-if="canWrite" size="small" :loading="pruning" @click="pruneScreenshots">清理截图（14 天）</ElButton>
    </header>
    <div v-if="logs.length" class="table-wrap collector-table-wrap">
      <table>
        <thead>
          <tr><th>开始时间</th><th>耗时</th><th>类型</th><th>目标</th><th>站点</th><th>状态</th><th>页数</th><th>成功</th><th>失败</th><th>重试</th><th>错误</th></tr>
        </thead>
        <tbody>
          <tr v-for="log in logs" :key="log.id">
            <td>{{ formatLocalDateTime(log.startTime) }}</td>
            <td :title="logPhaseTitle(log)">{{ logDuration(log.startTime, log.endTime) }}</td>
            <td>{{ collectorTypeLabel(log.taskType) }}</td>
            <td><strong>{{ collectorLogTargetLabel(log) }}</strong></td>
            <td>{{ log.marketplace || "-" }}</td>
            <td><span :class="['collector-status', `is-${log.status}`]">{{ statusText(log.status) }}</span></td>
            <td>{{ log.pageCount }}</td><td>{{ log.successCount }}</td><td>{{ log.failCount }}</td><td :title="`最大重试 ${maxRetries} 次`">{{ log.retryCount }}</td>
            <td class="collector-error-cell">
              <div class="collector-error-cell-inner">
                <span
                  v-if="logErrorCategory(log)"
                  :class="['ap-pill', 'collector-category-pill', `collector-pill--${collectorErrorCategoryTone(logErrorCategory(log))}`]"
                >{{ collectorErrorCategoryLabel(logErrorCategory(log)) }}</span>
                <span class="collector-error-text" :title="cleanCollectorError(log.errorMessage) || undefined">
                  {{ cleanCollectorError(log.errorMessage) || "-" }}
                </span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else class="empty-state collector-empty-state">
      <p>{{ logEmptyMessage }}</p>
    </div>
    <footer v-if="logsTotal > 0" class="collector-log-pagination">
      <span>当前显示 {{ logs.length }} 条</span>
      <ElPagination
        size="small"
        background
        layout="prev, pager, next"
        :current-page="logsCurrentPage"
        :page-size="logsLimit"
        :total="logsTotal"
        :disabled="logsLoading"
        @current-change="store.goToLogsPage"
      />
    </footer>
  </section>
</template>

<style scoped>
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
