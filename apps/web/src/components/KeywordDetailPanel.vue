<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import type { KeywordMonitor, SerpSnapshot } from "@amazon-monitor/shared";
import ListingAssetChips from "./ListingAssetChips.vue";
import { useKeywordMarketSize } from "../composables/useKeywordMarketSize";
import { useKeywordStore } from "../stores/keyword";
import { formatCompactCount, formatCount, imgFallback, validCouponText, validDealBadge } from "../utils/formatters";
import { snapshotProvenanceLabel, snapshotSyncedAtLabel } from "../utils/snapshotProvenance";
import { formatMoneyForMarketplace } from "../utils/marketplace-money";

interface Props {
  selectedKeyword: KeywordMonitor | null;
  topSnapshots: SerpSnapshot[];
}

interface Emits {
  (e: "chart-ready", element: HTMLDivElement | null): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();
const chartEl = ref<HTMLDivElement | null>(null);
const latestSnapshot = computed(() => props.topSnapshots[0]);

const keywordStore = useKeywordStore();
const { detail } = storeToRefs(keywordStore);

/**
 * Market size as Amazon printed it ("1-16 of over 20,000 results"). The total is
 * the only public figure for how crowded the keyword is; the per-page count
 * explains how many pages a full Top-N sweep needs.
 */
const marketSize = computed(() => {
  const summaries = detail.value?.serpSummaries ?? [];
  const first = summaries.find((item) => item.pageNo === 1) ?? summaries[0];
  if (!first) return null;
  const parts: string[] = [];
  if (first.resultTotal !== null) parts.push(`约 ${formatCount(first.resultTotal)} 条结果`);
  if (first.resultsPerPage !== null) parts.push(`${first.resultsPerPage} 条/页`);
  if (summaries.length > 1) parts.push(`已采 ${summaries.length} 页`);
  if (parts.length === 0) return null;
  return { label: parts.join(" · "), title: first.resultText ?? undefined };
});

const { trendLabel, competitionLabel, competitionTrend, sparklinePoints, load: loadMarketSize } = useKeywordMarketSize();

watch(
  () => [props.selectedKeyword?.id ?? null, props.topSnapshots[0]?.snapshotDate ?? null] as const,
  ([keywordId, date]) => {
    void loadMarketSize(keywordId, date ?? new Date().toISOString().slice(0, 10));
  },
  { immediate: true }
);

onMounted(() => {
  emit("chart-ready", chartEl.value);
});

watch(chartEl, (element) => {
  emit("chart-ready", element);
});

onBeforeUnmount(() => {
  emit("chart-ready", null);
});
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <h2>{{ selectedKeyword?.keyword ?? "关键词详情" }}</h2>
      <span>{{ topSnapshots.length }} 个商品</span>
      <span v-if="marketSize" class="panel-head-market" :title="marketSize.title">{{ marketSize.label }}</span>
      <span v-if="trendLabel" class="panel-head-market">{{ trendLabel }}</span>
      <span v-if="competitionLabel" class="panel-head-market" :title="competitionLabel.title">{{ competitionLabel.label }}</span>
      <span v-if="competitionTrend" class="panel-head-market" :title="competitionTrend.title">{{ competitionTrend.label }}</span>
      <svg
        v-if="sparklinePoints"
        class="market-size-spark"
        viewBox="0 0 64 18"
        role="img"
        :aria-label="trendLabel ?? '市场容量趋势'"
      >
        <polyline
          :points="sparklinePoints"
          fill="none"
          stroke="var(--apple-blue)"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <small class="panel-head-meta" :title="snapshotSyncedAtLabel(latestSnapshot)">
        {{ snapshotProvenanceLabel(latestSnapshot) }}
      </small>
    </div>
    <div ref="chartEl" class="chart"></div>
    <div class="product-grid">
      <article
        v-for="item in topSnapshots"
        :key="item.asin"
        class="product-row"
        :title="[item.sellerText, item.availabilityText].filter(Boolean).join(' · ') || undefined"
      >
        <img :src="item.imageUrl" :alt="item.title" loading="lazy" decoding="async" @error="imgFallback" />
        <div>
          <strong>{{ item.asin }}</strong>
          <span v-if="item.cardBadge" class="product-badge">{{ item.cardBadge }}</span>
          <ListingAssetChips v-if="item.detailCollectedAt" :flags="item" compact />
          <p>{{ item.title }}</p>
          <span>
            {{ item.brand || "未知品牌" }}
            <template v-if="item.boughtInPastMonth"> · 近月购 {{ formatCompactCount(item.boughtInPastMonth) }}+</template>
          </span>
        </div>
        <div class="rank-box">
          <strong>#{{ item.absoluteRank }}</strong>
          <span>{{ item.isSponsored ? "广告" : "自然" }}</span>
        </div>
        <div class="price-box">
          <strong>{{ formatMoneyForMarketplace(item.currentPrice, item.marketplace) }}</strong>
          <span v-if="validDealBadge(item.dealBadge)">{{ validDealBadge(item.dealBadge) }}</span>
          <span v-else-if="validCouponText(item.couponText)">{{ validCouponText(item.couponText) }}</span>
          <span v-else>常规价</span>
        </div>
      </article>
    </div>
  </section>
</template>
