<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { Activity, DollarSign, MessageSquare, Tag } from "@lucide/vue";
import { ElEmpty, ElSegmented, ElSkeleton, ElStatistic, ElTag } from "element-plus";
import type { ProductPriceHistory } from "@amazon-monitor/shared";
import { useProductPriceHistoryWindow } from "../../composables/useProductPriceHistoryWindow";
import {
  PRICE_HISTORY_WINDOW_OPTIONS,
  buildProductPriceTimelineChartOption,
  getProductPriceTimelinePoints,
  getProductPriceTimelineSummary
} from "../../utils/actionCenterPriceTimeline";
import type { ChartInstance } from "../../utils/echartsRuntime";
import { formatMoneyForMarketplace, formatSignedMoneyForMarketplace } from "../../utils/marketplace-money";

type EchartsRuntime = typeof import("../../utils/echartsRuntime");

const props = withDefaults(defineProps<{
  rows: ProductPriceHistory[];
  loading: boolean;
  /** When set the card loads this ASIN's whole price history so the span selector can widen the range. */
  asin?: string | null;
  categoryId?: number | null;
}>(), {
  asin: null,
  categoryId: null
});

const {
  windowKey,
  rows: historyRows,
  loading: historyLoading,
  error: historyError,
  hasAnyHistory
} = useProductPriceHistoryWindow({
  asin: () => props.asin,
  categoryId: () => props.categoryId,
  fallbackRows: () => props.rows
});

const chartEl = ref<HTMLDivElement | null>(null);
const loading = computed(() => props.loading || historyLoading.value);
const points = computed(() => getProductPriceTimelinePoints(historyRows.value));
const summary = computed(() => getProductPriceTimelineSummary(historyRows.value));
const recentRows = computed(() => points.value.slice(-8).reverse());
const priceDeltaValue = computed(() => Math.abs(summary.value?.effectivePriceDelta ?? 0));
const rangeLabel = computed(() => {
  const first = points.value[0]?.date ?? "";
  const last = points.value.at(-1)?.date ?? first;
  if (!first || !last) return "";
  return first === last ? first : `${first} → ${last}`;
});
const emptyDescription = computed(() => (hasAnyHistory.value ? "当前时间跨度内没有价格采集点" : "暂无价格历史证据"));

let runtimeReady: Promise<EchartsRuntime> | null = null;
let chart: ChartInstance | null = null;
let resizeObserver: ResizeObserver | null = null;

watch(
  () => [points.value, loading.value],
  () => {
    renderChart();
  },
  { immediate: true }
);

async function renderChart(): Promise<void> {
  await nextTick();
  if (loading.value || !summary.value || !chartEl.value) {
    disposeChart();
    return;
  }
  const runtime = await loadRuntime();
  if (loading.value || !summary.value || !chartEl.value) return;
  chart = chart ?? runtime.initChart(chartEl.value);
  chart.setOption(buildProductPriceTimelineChartOption(historyRows.value), true);
  chart.resize();
  bindResizeObserver();
}

function loadRuntime(): Promise<EchartsRuntime> {
  runtimeReady ??= import("../../utils/echartsRuntime");
  return runtimeReady;
}

function bindResizeObserver(): void {
  if (resizeObserver || !chartEl.value) return;
  resizeObserver = new ResizeObserver(() => {
    chart?.resize();
  });
  resizeObserver.observe(chartEl.value);
}

function disposeChart(): void {
  resizeObserver?.disconnect();
  resizeObserver = null;
  chart?.dispose();
  chart = null;
}


function formatReview(value: number | null | undefined, change: number | null | undefined): string {
  const total = value === null || value === undefined ? "-" : String(value);
  if (change === null || change === undefined || change === 0) return total;
  return `${total} (${change > 0 ? "+" : ""}${change})`;
}

onBeforeUnmount(disposeChart);
</script>

<template>
  <section class="price-timeline-card">
    <header>
      <Activity :size="16" />
      <div>
        <h3>ASIN 价格走势</h3>
        <small v-if="summary">
          {{ summary.pointCount }} 个采集点 / {{ summary.promoDayCount }} 个活动日<template v-if="rangeLabel"> · {{ rangeLabel }}</template>
        </small>
      </div>
      <ElTag v-if="summary" :type="summary.tone" effect="light" round>
        {{ summary.label }}
      </ElTag>
    </header>

    <div class="timeline-toolbar">
      <ElSegmented
        v-model="windowKey"
        :options="PRICE_HISTORY_WINDOW_OPTIONS"
        size="small"
        aria-label="价格走势时间跨度"
      />
      <small class="timeline-hint">以最新采集日为终点</small>
    </div>

    <ElSkeleton v-if="loading" animated :rows="3" />
    <ElEmpty v-else-if="!summary" :description="emptyDescription" :image-size="56" />
    <template v-else>
      <div class="timeline-kpis">
        <ElStatistic title="标价" :value="summary.latestCurrentPrice ?? 0" prefix="$" :precision="2" />
        <ElStatistic title="成交价" :value="summary.latestEffectivePrice ?? 0" prefix="$" :precision="2" />
        <ElStatistic title="价格变化" :value="priceDeltaValue" prefix="$" :precision="2" />
        <ElStatistic title="Review 数" :value="summary.latestReviewCount ?? 0" />
        <ElStatistic title="Review 增量" :value="summary.reviewDelta ?? 0" />
        <ElStatistic title="区间最低成交价" :value="summary.lowestEffectivePrice ?? 0" prefix="$" :precision="2" />
      </div>

      <div ref="chartEl" class="price-chart" aria-label="价格与 Review 走势图"></div>

      <div class="timeline-rows">
        <article v-for="row in recentRows" :key="`${row.date}-${row.effectivePrice ?? 'na'}`">
          <time>{{ row.date.slice(5) }}</time>
          <strong>{{ formatMoneyForMarketplace(row.effectivePrice, rows[0]?.marketplace) }}</strong>
          <span>
            <DollarSign :size="13" />
            {{ formatMoneyForMarketplace(row.currentPrice, rows[0]?.marketplace) }}
          </span>
          <span>
            <MessageSquare :size="13" />
            {{ formatReview(row.reviewCount, row.reviewCountChange) }}
          </span>
          <em>
            <Tag v-if="row.promoLabel" :size="13" />
            {{ row.promoLabel || "No promo" }}
          </em>
        </article>
      </div>

      <p class="trend-note">
        Effective price uses final estimated price when coupons are available; orange markers show Coupon or Deal days.
        Latest effective price movement: {{ formatSignedMoneyForMarketplace(summary.effectivePriceDelta, rows[0]?.marketplace) }}.
      </p>
    </template>

    <p v-if="historyError" class="timeline-error" :title="historyError">
      价格历史加载失败，已回退到当前可用采集点。
    </p>
  </section>
</template>

<style scoped>
.price-timeline-card {
  display: grid;
  gap: 12px;
}

.price-timeline-card > header {
  align-items: center;
  color: var(--apple-label);
  display: grid;
  gap: 8px;
  grid-template-columns: auto minmax(0, 1fr) auto;
}

.price-timeline-card h3 {
  font-size: 15px;
  margin: 0;
}

.price-timeline-card small,
.timeline-rows em,
.timeline-rows span,
.trend-note {
  color: var(--apple-label-secondary);
  font-size: 12px;
}

.timeline-toolbar {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
}

.timeline-hint {
  flex: 0 0 auto;
}

.timeline-error {
  color: var(--apple-red-text);
  font-size: 12px;
  line-height: 1.6;
  margin: 0;
}

.timeline-kpis {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.timeline-kpis :deep(.el-statistic) {
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  min-width: 0;
  padding: 10px;
}

.price-chart {
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  height: 240px;
  min-width: 0;
}

.timeline-rows {
  display: grid;
  gap: 6px;
}

.timeline-rows article {
  align-items: center;
  background: var(--apple-canvas-raised);
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  display: grid;
  gap: 8px;
  grid-template-columns: 48px 72px 72px 88px minmax(0, 1fr);
  min-height: 38px;
  padding: 7px 9px;
}

.timeline-rows time {
  color: var(--apple-label-secondary);
  font-size: 12px;
}

.timeline-rows strong {
  color: var(--apple-label);
  font-weight: 700;
}

.timeline-rows span,
.timeline-rows em {
  align-items: center;
  display: inline-flex;
  gap: 4px;
  min-width: 0;
}

.timeline-rows em {
  font-style: normal;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.timeline-rows svg {
  color: var(--apple-blue);
  flex: 0 0 auto;
}

.trend-note {
  line-height: 1.6;
  margin: 0;
}

@media (max-width: 640px) {
  .timeline-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .timeline-rows article {
    align-items: start;
    grid-template-columns: 48px minmax(0, 1fr);
  }

  .timeline-rows article > *:not(time) {
    grid-column: 2;
  }
}
</style>
