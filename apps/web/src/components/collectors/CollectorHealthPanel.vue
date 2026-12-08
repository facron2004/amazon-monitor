<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { ElButton } from "element-plus";
import { Activity, AlertTriangle, Clock3, RefreshCw, Server } from "@lucide/vue";
import type { CollectFailureSummary, CollectorLimitValue } from "../../api-types";
import { formatLocalDateTime } from "../../utils/formatters";
import { cleanCollectorError } from "../../utils/collector-error-display";
import { useCollectorsStore } from "../../stores/collectors";
import {
  collectionFreshnessState,
  collectErrorCategoryBreakdown,
  collectMarketplaceBreakdown,
  collectorDetailShareWarning,
  collectorHealthAdvice,
  collectorHealthScore,
  collectorTaskTypeLabels,
  collectFailureRateLabel,
  collectFailureTrendLabel,
  collectorTypeLabel,
  qualityGapStreaks,
  queueRetryBackoffSummary,
  queueSummaryDetail,
  keywordSerpCoverageDetail,
  keywordSerpCoverageSummary,
  collectorLimitGroupLabel,
  collectorLimitKeyLabel,
  formatCollectorLimitValue,
  throughputDetail,
  throughputMarketplaceDetail,
  formatElapsedMs,
  reviewCriticalPassTotals,
  reviewPassMixSummary,
  workerDisplay
} from "../../utils/collector-display";

const store = useCollectorsStore();
const { freshness, queueStats, workerStatus, failedJobs, loadedAt, reviewCriticalStats, failureSummary, failureDays, detailRetries, durationTrend, browserPoolStats, bsrQuality, bsrQualityIssues, keywordCoverage, detailCache, throughput, queueSummary, limits, alerts, keywordSerpCoverage } = storeToRefs(store);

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
    : null,
  queueOldestMinutes: queueOldestWait.value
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
const serpCoverage = computed(() => keywordSerpCoverageSummary(keywordSerpCoverage.value));
const keywordCoverageTitle = computed(() => {
  const parts = [keywordSerpCoverageDetail(keywordSerpCoverage.value), keywordCoverageDetail.value].filter(
    (part): part is string => typeof part === "string" && part.length > 0
  );
  return parts.length > 0 ? parts.join("｜") : undefined;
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
const queueOldestWait = computed(() => {
  const summary = queueSummary.value;
  if (!summary) return null;
  return Math.max(0, ...summary.rows.map((row) => row.oldestPendingMinutes ?? 0));
});
const queueBackoff = computed(() => queueRetryBackoffSummary(queueSummary.value, queueStats.value));
const queueSummaryTone = computed(() => {
  const summary = queueSummary.value;
  if (!summary) return "is-healthy";
  return summary.totals.failed > 0 || (queueOldestWait.value ?? 0) >= 30 || summary.totals.pending > 20 || queueBackoff.value.count > 0
    ? "is-warning"
    : "is-healthy";
});
const queueSummaryLabel = computed(() => {
  const summary = queueSummary.value;
  if (!summary) return "暂无队列数据";
  return `pending ${summary.totals.pending} · processing ${summary.totals.processing} · 最久等待 ${queueOldestWait.value ?? 0} 分钟`;
});
const throughputTotals = computed(() => {
  const data = throughput.value;
  if (!data) return null;
  return data.rows.reduce(
    (accumulator, row) => ({
      jobs: accumulator.jobs + row.jobs,
      failures: accumulator.failures + row.failures
    }),
    { jobs: 0, failures: 0 }
  );
});
const throughputMarketplaceItems = computed(() => collectMarketplaceBreakdown(null, throughput.value));
const throughputTitle = computed(() => {
  const parts = [throughputDetail(throughput.value), throughputMarketplaceDetail(throughput.value)].filter(
    (part): part is string => typeof part === "string" && part.length > 0
  );
  return parts.length > 0 ? parts.join("｜") : undefined;
});
const throughputLabel = computed(() => {
  const totals = throughputTotals.value;
  if (!totals || totals.jobs === 0) return "近 7 天暂无采集记录";
  const rate = Math.round((totals.failures / totals.jobs) * 100);
  return `近 7 天 ${totals.jobs} 次任务 · 失败 ${totals.failures}（${rate}%）`;
});
const AUTO_REFRESH_MS = 60_000;
const autoRefreshStorageKey = "amazon-monitor:collectors-auto-refresh";
const autoRefresh = ref(false);
let autoRefreshTimer: ReturnType<typeof setInterval> | null = null;

function stopAutoRefresh(): void {
  if (autoRefreshTimer !== null) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

function syncAutoRefresh(enabled: boolean): void {
  stopAutoRefresh();
  if (!enabled) return;
  autoRefreshTimer = setInterval(() => {
    void store.fetchCenter();
  }, AUTO_REFRESH_MS);
}

function toggleAutoRefresh(): void {
  autoRefresh.value = !autoRefresh.value;
  try {
    localStorage.setItem(autoRefreshStorageKey, autoRefresh.value ? "1" : "0");
  } catch {
    // storage can be unavailable in private mode; the toggle still works for this session
  }
  syncAutoRefresh(autoRefresh.value);
}

watch(autoRefresh, (enabled) => syncAutoRefresh(enabled), { flush: "post" });
onBeforeUnmount(stopAutoRefresh);

try {
  autoRefresh.value = localStorage.getItem(autoRefreshStorageKey) === "1";
} catch {
  autoRefresh.value = false;
}
if (autoRefresh.value) {
  syncAutoRefresh(true);
}

function isCollectorLimitValue(value: unknown): value is CollectorLimitValue {
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return true;
  if (value !== null && typeof value === "object") {
    return (
      "width" in value &&
      "height" in value &&
      typeof value.width === "number" &&
      typeof value.height === "number"
    );
  }
  return false;
}

function isCollectorLimitGroup(value: unknown): value is Record<string, CollectorLimitValue | undefined> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !isCollectorLimitValue(value);
}

const limitsOpen = ref(false);
const limitGroups = computed(() => {
  const groups: Array<{ group: string; label: string; rows: Array<{ key: string; label: string; value: string }> }> = [];
  const topLevelRows: Array<{ key: string; label: string; value: string }> = [];
  for (const [group, values] of Object.entries(limits.value ?? {})) {
    if (isCollectorLimitGroup(values)) {
      const rows = Object.entries(values)
        .filter((entry): entry is [string, CollectorLimitValue] => entry[1] !== undefined)
        .map(([key, value]) => ({
          key,
          label: collectorLimitKeyLabel(key),
          value: formatCollectorLimitValue(value)
        }));
      if (rows.length > 0) {
        groups.push({ group, label: collectorLimitGroupLabel(group), rows });
      }
    } else if (isCollectorLimitValue(values)) {
      topLevelRows.push({
        key: group,
        label: collectorLimitKeyLabel(group),
        value: formatCollectorLimitValue(values)
      });
    }
  }
  if (topLevelRows.length > 0) {
    groups.push({
      group: "antiBlock",
      label: collectorLimitGroupLabel("antiBlock"),
      rows: topLevelRows
    });
  }
  return groups;
});
const alertItems = computed(() => alerts.value?.alerts ?? []);
const healthTone = computed(() => `is-${healthScore.value.tone}`);
const healthLabel = computed(() => ({ healthy: "良好", warning: "注意", danger: "风险" })[healthScore.value.tone]);
const healthDetail = computed(() =>
  healthScore.value.breakdown.length > 0 ? healthScore.value.breakdown.join("；") : "失败率、补采率、冷却页与耗时占比均正常"
);
const failureDetails = computed<CollectFailureSummary | null>(() => failureSummary.value);
const failureRows = computed(() => failureDetails.value?.byType ?? []);
const errorCategoryEntries = computed(() => collectErrorCategoryBreakdown(failureDetails.value));
const topErrorRows = computed(() => failureDetails.value?.topErrors ?? []);
const marketplaceBreakdown = computed(() => collectMarketplaceBreakdown(failureDetails.value, throughput.value));
const hasFailureSection = computed(
  () =>
    failureRows.value.length > 0 ||
    errorCategoryEntries.value.length > 0 ||
    topErrorRows.value.length > 0 ||
    marketplaceBreakdown.value.length > 0
);
const failureTrend = computed(() => collectFailureTrendLabel(failureDetails.value?.daily ?? []));
const failureRate = computed(() => collectFailureRateLabel(failureDetails.value?.byType ?? []));
const taskTypeLabelsByKey: Record<string, string> = collectorTaskTypeLabels;
function freshnessTaskLabel(taskType: string): string {
  return taskTypeLabelsByKey[taskType] ?? collectorTypeLabel(taskType);
}
function topErrorFor(taskType: string): string | null {
  return failureDetails.value?.topErrors.find((row) => row.taskType === taskType)?.message ?? null;
}
const oldestWait = computed(() =>
  queueStats.value?.pendingCount
    ? `最久等待 ${formatElapsedMs(queueStats.value.oldestPendingAgeMs)}`
    : "无等待任务"
);
</script>

<template>
  <div class="collector-health-grid">
    <section v-if="alertItems.length" class="collector-alerts">
      <article
        v-for="(alert, index) in alertItems"
        :key="`${alert.code}-${index}`"
        :class="['collector-alert', alert.severity === 'warning' ? 'is-warning' : 'is-info']"
      >
        <strong>{{ alert.title }}</strong>
        <span>{{ alert.detail }}</span>
      </article>
    </section>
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
        <small :title="keywordCoverageTitle">{{ keywordCoverageLabel }}</small>
        <small v-if="serpCoverage" class="collector-card-note">{{ serpCoverage.label }}</small>
        <small v-if="serpCoverage?.lowItems.length" class="collector-card-note">
          低渲染：{{ serpCoverage.lowItems.map((row) => `${row.keyword} ${row.coverageRate}%（${row.date}）`).join(" · ") }}
        </small>
        <small v-if="keywordCoverageDetail" class="collector-card-note">{{ keywordCoverageDetail }}</small>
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
      <div :class="['collector-health-icon', queueSummaryTone]"><Activity :size="18" /></div>
      <div>
        <span>队列等待</span>
        <strong>{{ queueSummary ? queueSummary.totals.pending + queueSummary.totals.processing : "—" }}</strong>
        <small :title="queueSummaryDetail(queueSummary)">{{ queueSummaryLabel }}</small>
        <small v-if="queueBackoff.count > 0 || queueBackoff.nextRetryAt" class="collector-card-note">
          重试退避 {{ queueBackoff.count }} 个<template v-if="queueBackoff.nextRetryAt"> · 下次 {{ formatLocalDateTime(queueBackoff.nextRetryAt) }}</template>
        </small>
      </div>
    </article>
    <article class="collector-health-card">
      <div class="collector-health-icon"><Activity :size="18" /></div>
      <div>
        <span>近 7 天吞吐</span>
        <strong>{{ throughputTotals ? throughputTotals.jobs : "—" }}</strong>
        <small :title="throughputTitle">{{ throughputLabel }}</small>
        <small v-if="throughputMarketplaceItems.length" class="collector-card-note">
          站点：{{ throughputMarketplaceItems.map((row) => `${row.marketplace} ${row.totalJobs}次/败${row.failedJobs}`).join(" · ") }}
        </small>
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

  <section v-if="hasFailureSection" class="panel collector-failure-panel">
    <header class="collector-section-head">
      <div>
        <p class="eyebrow">失败分布</p>
        <h3>近 {{ failureDays }} 天采集失败</h3>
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
    <div v-if="failureRows.length > 0" class="collector-failure-list">
      <article v-for="row in failureRows" :key="row.taskType" class="collector-failure-row">
        <strong>{{ collectorTypeLabel(row.taskType) }}</strong>
        <span>{{ row.failedJobs }} / {{ row.totalJobs }} 失败</span>
        <small :title="topErrorFor(row.taskType) ?? undefined">{{ topErrorFor(row.taskType) ?? "无错误信息" }}</small>
      </article>
    </div>
    <div v-if="errorCategoryEntries.length > 0" class="collector-failure-subblock">
      <h4 class="collector-failure-subtitle">错误分类</h4>
      <div class="collector-failure-pills">
        <span
          v-for="item in errorCategoryEntries"
          :key="item.category"
          :class="['ap-pill', `collector-pill--${item.tone}`]"
        >{{ item.label }} {{ item.count }}</span>
      </div>
    </div>
    <div v-if="marketplaceBreakdown.length > 0" class="collector-failure-subblock">
      <h4 class="collector-failure-subtitle">站点失败 / 封锁分布</h4>
      <div class="collector-failure-pills">
        <span
          v-for="row in marketplaceBreakdown"
          :key="row.marketplace"
          :class="['ap-pill', (row.blockedJobs ?? 0) > 0 ? 'collector-pill--danger' : row.failedJobs > 0 ? 'collector-pill--warning' : 'collector-pill--neutral']"
        >
          {{ row.marketplace }} · {{ row.failedJobs }}/{{ row.totalJobs }} 失败（{{ row.failureRate }}%）<template v-if="row.blockedJobs !== null && row.blockedJobs > 0"> · 封锁 {{ row.blockedJobs }}</template>
        </span>
      </div>
    </div>
    <div v-if="topErrorRows.length > 0" class="collector-failure-subblock">
      <h4 class="collector-failure-subtitle">高频错误明细（Top {{ topErrorRows.length }}）</h4>
      <ul class="collector-top-errors">
        <li v-for="(err, index) in topErrorRows" :key="`${err.taskType}-${index}`">
          <span class="collector-top-error-type">{{ collectorTypeLabel(err.taskType) }}</span>
          <span class="collector-top-error-count">×{{ err.count }}</span>
          <span class="collector-top-error-message" :title="cleanCollectorError(err.message)">{{ cleanCollectorError(err.message) }}</span>
        </li>
      </ul>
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
          <strong>{{ freshnessTaskLabel(item.taskType) }}</strong>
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
      <section class="collector-limits">
    <button
      type="button"
      class="collector-limits-toggle"
      :aria-pressed="autoRefresh"
      @click="toggleAutoRefresh"
    >
      {{ autoRefresh ? "自动刷新：开（60s）" : "自动刷新：关" }}
    </button>
    <button type="button" class="collector-limits-toggle" :aria-expanded="limitsOpen" @click="limitsOpen = !limitsOpen">
      {{ limitsOpen ? "收起采集参数" : "查看采集参数（生效值）" }}
    </button>
    <div v-if="limitsOpen && limitGroups.length" class="collector-limits-body">
      <div v-for="group in limitGroups" :key="group.group" class="collector-limits-group">
        <h4>{{ group.label }}</h4>
        <dl>
          <template v-for="row in group.rows" :key="`${group.group}-${row.key}`">
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </template>
        </dl>
      </div>
    </div>
  </section>
</div>
  </section>
</template>

<style scoped>
.collector-card-note {
  white-space: normal;
  overflow: visible;
  text-overflow: unset;
  line-height: 1.4;
}

.collector-failure-subblock {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--apple-separator);
}

.collector-failure-subtitle {
  margin: 0 0 6px;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--apple-label);
}

.collector-failure-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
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

.collector-top-errors {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 4px;
}

.collector-top-errors li {
  display: grid;
  grid-template-columns: 96px 48px minmax(0, 1fr);
  align-items: start;
  gap: 8px;
  font-size: var(--text-xs);
  color: var(--apple-label-secondary);
}

.collector-top-error-type {
  font-weight: 600;
  color: var(--apple-label);
}

.collector-top-error-count {
  font-variant-numeric: tabular-nums;
  color: var(--apple-red-text);
}

.collector-top-error-message {
  word-break: break-word;
  line-height: 1.4;
}
</style>
