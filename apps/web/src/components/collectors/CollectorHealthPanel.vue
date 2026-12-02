<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { ElButton } from "element-plus";
import { Activity, AlertTriangle, Clock3, RefreshCw, Server } from "@lucide/vue";
import { formatLocalDateTime } from "../../utils/formatters";
import { useCollectorsStore } from "../../stores/collectors";
import {
  collectionFreshnessState,
  collectorDetailShareWarning,
  collectorHealthAdvice,
  collectorHealthScore,
  collectorTaskTypeLabels,
  collectFailureRateLabel,
  collectFailureTrendLabel,
  collectorTypeLabel,
  qualityGapStreaks,
  formatElapsedMs,
  reviewCriticalPassTotals,
  reviewPassMixSummary,
  workerDisplay
} from "../../utils/collector-display";

const store = useCollectorsStore();
const { freshness, queueStats, workerStatus, failedJobs, loadedAt, reviewCriticalStats, failureSummary, failureDays, detailRetries, durationTrend, browserPoolStats, bsrQuality, bsrQualityIssues, keywordCoverage, detailCache } = storeToRefs(store);

const worker = computed(() => workerDisplay(workerStatus.value));
const activeQueueCount = computed(() =>
  (queueStats.value?.pendingCount ?? 0) + (queueStats.value?.processingCount ?? 0)
);
const completedCount = computed(() => queueStats.value?.completedRecentCount ?? 0);
const reviewTotals = computed(() => reviewCriticalPassTotals(reviewCriticalStats.value));
const passMix = computed(() => reviewPassMixSummary(reviewCriticalStats.value));
const detailShareWarning = computed(() => collectorDetailShareWarning(durationTrend.value));
const failureRatePercent = computed(() => {
  const rows = failureSummary.value?.byType ?? [];
  const jobs = rows.reduce((sum, row) => sum + row.totalJobs, 0);
  if (jobs === 0) return null;
  return Math.round((rows.reduce((sum, row) => sum + row.failedJobs, 0) / jobs) * 100);
});
const coolingAsinCount = computed(() =>
  detailRetries.value.filter((state) => {
    if (!state.nextRetryAt) return false;
    return new Date(state.nextRetryAt).getTime() > Date.now();
  }).length
);
const browserReuseRate = computed(() => {
  const stats = browserPoolStats.value;
  if (!stats) return null;
  const total = stats.launches + stats.reuses;
  return total > 0 ? Math.round((stats.reuses / total) * 100) : null;
});
const bsrQualityOkRate = computed(() => {
  const quality = bsrQuality.value;
  if (!quality || quality.total <= 0) return null;
  return Math.round((quality.ok / quality.total) * 100);
});
const healthScore = computed(() => collectorHealthScore({
  failureRate: failureRatePercent.value,
  criticalTriggerRate: reviewTotals.value?.rate ?? null,
  coolingAsinCount: coolingAsinCount.value,
  detailShareWarning: detailShareWarning.value,
  browserReuseRate: browserReuseRate.value,
  bsrQualityOkRate: bsrQualityOkRate.value,
  keywordPartialRate: keywordCoverage.value?.partialRate ?? null,
  detailCacheHitRate: detailCache.value && detailCache.value.hits + detailCache.value.misses > 0
    ? Math.round((detailCache.value.hits / (detailCache.value.hits + detailCache.value.misses)) * 100)
    : null
}));
const keywordCoverageTone = computed(() =>
  keywordCoverage.value && keywordCoverage.value.partialJobs > 0 ? "is-warning" : "is-healthy"
);
const keywordCoverageLabel = computed(() =>
  keywordCoverage.value
    ? `近 7 天 ${keywordCoverage.value.jobs} 次 · partial ${keywordCoverage.value.partialJobs}（${keywordCoverage.value.partialRate}%）`
    : "近 7 天暂无关键词采集"
);
const keywordCoverageDetail = computed(() => {
  const top = keywordCoverage.value?.topKeywords ?? [];
  return top.length > 0 ? `高频 partial：${top.map((item) => `${item.keyword} ×${item.partialJobs}`).join(" · ")}` : undefined;
});
const bsrQualityTone = computed(() =>
  bsrQuality.value && (bsrQuality.value.partial > 0 || bsrQuality.value.empty > 0) ? "is-warning" : "is-healthy"
);
const bsrQualityLabel = computed(() =>
  bsrQuality.value
    ? `ok ${bsrQuality.value.ok} · partial ${bsrQuality.value.partial} · empty ${bsrQuality.value.empty}`
    : "近 7 天暂无类目采集"
);
const qualityStreaks = computed(() => qualityGapStreaks(bsrQualityIssues.value));
const persistentGapCount = computed(() => qualityStreaks.value.filter((streak) => streak.days >= 2).length);
function streakDaysFor(row: { category: string; sourceName: string }): number {
  return qualityStreaks.value.find((streak) => streak.category === row.category && streak.sourceName === row.sourceName)?.days ?? 1;
}
const healthAdvice = computed(() => collectorHealthAdvice(healthScore.value.breakdown));
const healthTone = computed(() => `is-${healthScore.value.tone}`);
const healthLabel = computed(() => ({ healthy: "良好", warning: "注意", danger: "风险" })[healthScore.value.tone]);
const healthDetail = computed(() =>
  healthScore.value.breakdown.length > 0 ? healthScore.value.breakdown.join("；") : "失败率、补采率、冷却页与耗时占比均正常"
);
const failureRows = computed(() => failureSummary.value?.byType ?? []);
const failureTrend = computed(() => collectFailureTrendLabel(failureSummary.value?.daily ?? []));
const failureRate = computed(() => collectFailureRateLabel(failureSummary.value?.byType ?? []));
function topErrorFor(taskType: string): string | null {
  return failureSummary.value?.topErrors.find((row) => row.taskType === taskType)?.message ?? null;
}
const oldestWait = computed(() =>
  queueStats.value?.pendingCount
    ? `最久等待 ${formatElapsedMs(queueStats.value.oldestPendingAgeMs)}`
    : "无等待任务"
);
</script>

<template>
  <div class="collector-health-grid">
    <article class="collector-health-card">
      <div :class="['collector-health-icon', `is-${worker.tone}`]"><Server :size="18" /></div>
      <div>
        <span>采集 Worker</span><strong>{{ worker.label }}</strong><small>{{ worker.detail }}</small>
        <ElButton v-if="worker.tone === 'danger'" size="small" class="collector-worker-restart" @click="store.restartWorker()">
          <template #icon><RefreshCw :size="14" /></template>
          重启 Worker
        </ElButton>
      </div>
    </article>
    <article class="collector-health-card">
      <div class="collector-health-icon is-info"><Activity :size="18" /></div>
      <div><span>活动队列</span><strong>{{ activeQueueCount }}</strong><small>{{ oldestWait }}</small></div>
    </article>
    <article class="collector-health-card">
      <div class="collector-health-icon is-healthy"><Clock3 :size="18" /></div>
      <div><span>已完成任务</span><strong>{{ completedCount }}</strong><small>当前队列历史累计</small></div>
    </article>
    <article class="collector-health-card">
      <div :class="['collector-health-icon', failedJobs.length ? 'is-danger' : 'is-neutral']"><AlertTriangle :size="18" /></div>
      <div><span>失败任务</span><strong>{{ failedJobs.length }}</strong><small>{{ loadedAt ? `${formatLocalDateTime(loadedAt)} 更新` : "等待刷新" }}</small></div>
    </article>
    <article class="collector-health-card">
      <div :class="['collector-health-icon', keywordCoverageTone]"><Activity :size="18" /></div>
      <div>
        <span>关键词采集覆盖</span>
        <strong>{{ keywordCoverage ? `${keywordCoverage.jobs - keywordCoverage.partialJobs}/${keywordCoverage.jobs}` : "—" }}</strong>
        <small :title="keywordCoverageDetail">{{ keywordCoverageLabel }}</small>
      </div>
    </article>
    <article class="collector-health-card">
      <div :class="['collector-health-icon', bsrQualityTone]"><Activity :size="18" /></div>
      <div>
        <span>类目采集质量</span>
        <strong>{{ bsrQuality ? bsrQuality.total : 0 }}</strong>
        <small>{{ bsrQualityLabel }}</small>
      </div>
    </article>
    <article class="collector-health-card">
      <div :class="['collector-health-icon', healthTone]"><strong class="collector-health-score-value">{{ healthScore.score }}</strong></div>
      <div>
        <span>采集健康评分</span>
        <strong>{{ healthLabel }}</strong>
        <small v-if="healthAdvice" :title="healthAdvice.detail">{{ healthAdvice.label }}</small>
        <small v-else :title="healthDetail">{{ healthDetail }}</small>
      </div>
    </article>
    <article class="collector-health-card">
      <div :class="['collector-health-icon', reviewTotals && reviewTotals.rate >= 60 ? 'is-danger' : 'is-info']"><Activity :size="18" /></div>
      <div>
        <span>Review 差评补采</span>
        <strong>{{ reviewTotals ? `${reviewTotals.criticalJobs}/${reviewTotals.jobs}` : "—" }}</strong>
        <small>{{ reviewTotals ? `近 30 天触发 ${reviewTotals.rate}% · 补回 ${reviewTotals.criticalReviews} 条` : "近 30 天暂无 Review 采集" }}</small>
        <small v-if="passMix" :title="passMix.title">{{ passMix.label }}</small>
      </div>
    </article>
  </div>

  <section v-if="bsrQualityIssues.length > 0" class="panel collector-quality-issue-panel">
    <header class="collector-section-head">
      <div>
        <p class="eyebrow">采集缺口</p>
        <h3>近 7 天类目采集缺口</h3>
      </div>
      <span>{{ bsrQualityIssues.length }} 条 · {{ persistentGapCount }} 个类目连续缺口</span>
    </header>
    <ul class="collector-quality-issue-list">
      <li v-for="row in bsrQualityIssues.slice(0, 5)" :key="`${row.snapshotDate}-${row.sourceName}-${row.category}`">
        <strong>{{ row.category }}</strong>
        <span>{{ row.snapshotDate }} · {{ row.qualityStatus }} · {{ row.actualCount }}/{{ row.expectedCount ?? "-" }}</span>
        <small :title="row.issue ?? undefined">{{ row.issue ?? "-" }}</small>
        <span v-if="streakDaysFor(row) >= 2" class="collector-gap-streak">连续 {{ streakDaysFor(row) }} 天</span>
      </li>
    </ul>
  </section>

  <section v-if="failureRows.length > 0" class="panel collector-failure-panel">
    <header class="collector-section-head">
      <div>
        <p class="eyebrow">失败分布</p>
        <h3>近 7 天采集失败</h3>
      </div>
      <div class="collector-failure-actions">
        <ElButton
          v-for="option in [7, 30]"
          :key="option"
          size="small"
          :type="failureDays === option ? 'primary' : undefined"
          @click="store.loadFailureSummary(option)"
        >{{ option }} 天</ElButton>
        <span v-if="failureRate" class="collector-failure-rate" :title="failureRate.title">{{ failureRate.label }}</span>
      </div>
      <span v-if="failureTrend" :title="failureTrend.title">{{ failureTrend.label }}</span>
    </header>
    <div class="collector-failure-list">
      <article v-for="row in failureRows" :key="row.taskType" class="collector-failure-row">
        <strong>{{ collectorTypeLabel(row.taskType) }}</strong>
        <span>{{ row.failedJobs }} / {{ row.totalJobs }} 失败</span>
        <small :title="topErrorFor(row.taskType) ?? undefined">{{ topErrorFor(row.taskType) ?? "无错误信息" }}</small>
      </article>
    </div>
  </section>

  <section class="panel collector-freshness-panel">
    <header class="collector-section-head">
      <div>
        <p class="eyebrow">数据新鲜度</p>
        <h3>数据新鲜度</h3>
      </div>
      <span>按采集域检查最后成功时间与失败占比</span>
    </header>
    <div class="collector-freshness-list">
      <article v-for="item in freshness" :key="item.taskType" class="collector-freshness-row">
        <div>
          <strong>{{ collectorTaskTypeLabels[item.taskType] }}</strong>
          <span>最近完成 {{ item.lastCompletedAt ? formatLocalDateTime(item.lastCompletedAt) : "-" }}</span>
        </div>
        <div class="collector-freshness-counts">
          <span>{{ item.totalJobs }} 个任务</span>
          <span>{{ item.failedJobs }} 个失败</span>
        </div>
        <div :class="['collector-freshness-state', `is-${collectionFreshnessState(item).tone}`]">
          <strong>{{ collectionFreshnessState(item).label }}</strong>
          <span>{{ collectionFreshnessState(item).detail }}</span>
        </div>
      </article>
      <div v-if="freshness.length === 0" class="collector-inline-empty">暂无新鲜度记录，发起首次采集后这里会显示证据时间。</div>
    </div>
  </section>
</template>
