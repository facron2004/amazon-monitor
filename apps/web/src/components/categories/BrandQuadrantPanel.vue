<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { CategoryBrandQuadrantResponse } from "../../api-types";
import { categoryApi } from "../../api-categories";
import { formatMoneyForMarketplace } from "../../utils/marketplace-money";

const props = defineProps<{ categoryId: number; date: string }>();

const data = ref<CategoryBrandQuadrantResponse | null>(null);
const loading = ref(false);
const failed = ref(false);
const relaxed = ref(false);

async function load(): Promise<void> {
  if (!props.categoryId || !props.date) {
    data.value = null;
    return;
  }
  loading.value = true;
  failed.value = false;
  try {
    data.value = await categoryApi.brandQuadrant(
      props.categoryId,
      props.date,
      relaxed.value ? { minProducts: 1, ratingFloor: 4.0 } : {},
    );
  } catch {
    data.value = null;
    failed.value = true;
  } finally {
    loading.value = false;
  }
}

watch(() => [props.categoryId, props.date, relaxed.value] as const, () => void load(), { immediate: true });

const marketplace = computed(() => data.value?.marketplace ?? "amazon.com");
const summary = computed(() => data.value?.summary ?? null);
const hasEvidence = computed(() => (summary.value?.total ?? 0) > 0);
const medianLabel = computed(() => {
  const price = summary.value?.medianPrice ?? null;
  const rating = summary.value?.medianRating ?? null;
  if (price === null || rating === null) return "证据不足";
  const coverage = data.value?.coverage;
  const sample = coverage ? ` · 样本 ${coverage.collected}/${coverage.target}` : "";
  return `中位价 ${formatMoneyForMarketplace(price, marketplace.value)} · 中位评分 ${rating}${sample}`;
});
const formatStat = (stat: { count: number; avgPrice: number | null; avgRating: number | null }): string => {
  if (stat.count === 0 || stat.avgPrice === null || stat.avgRating === null) return "";
  return `均价 ${formatMoneyForMarketplace(stat.avgPrice, marketplace.value)} · ${stat.avgRating}★`;
};
const cards = computed(() => {
  const quadrants = data.value?.quadrants;
  if (!quadrants) return [];
  return [
    { key: "hh", label: "高价高口碑", brands: quadrants.highPriceHighRating, stat: quadrants.stats.highPriceHighRating, tone: "is-success" },
    { key: "hl", label: "高价低口碑", brands: quadrants.highPriceLowRating, stat: quadrants.stats.highPriceLowRating, tone: "is-warning" },
    { key: "lh", label: "低价高口碑", brands: quadrants.lowPriceHighRating, stat: quadrants.stats.lowPriceHighRating, tone: "is-info" },
    { key: "ll", label: "低价低口碑", brands: quadrants.lowPriceLowRating, stat: quadrants.stats.lowPriceLowRating, tone: "is-danger" }
  ];
});
const pricePercentileLabel = computed(() => {
  const percentiles = data.value?.pricePercentiles;
  if (!percentiles || percentiles.p50 === null) return "";
  const money = (value: number | null) =>
    value === null ? "-" : formatMoneyForMarketplace(value, marketplace.value);
  return `价格分位 P25 ${money(percentiles.p25)} · P50 ${money(percentiles.p50)} · P75 ${money(percentiles.p75)}`;
});
const opportunityLabel = computed(() => {
  const items = data.value?.opportunities ?? [];
  if (items.length === 0) return "机会位：暂无（价格 ≤ 中位且评分 ≥ 4.4 的品牌）";
  const detail = items
    .slice(0, 6)
    .map(
      (item) =>
        `${item.brand}（${formatMoneyForMarketplace(item.avgPrice, marketplace.value)} · ${item.avgRating}★）`,
    )
    .join("、");
  return `机会位：${detail}`;
});
</script>

<template>
  <section v-if="hasEvidence || loading" class="panel brand-quadrant-panel">
    <header class="panel-head">
      <h2>品牌口碑/价格四象限</h2>
      <span>{{ loading ? "加载中…" : failed ? "加载失败" : medianLabel }}</span>
      <button
        type="button"
        class="brand-quadrant-toggle"
        :aria-pressed="relaxed"
        @click="relaxed = !relaxed"
      >
        {{ relaxed ? "门槛：放宽（≥1 上榜 · 评分≥4.0）" : "门槛：默认（≥3 上榜 · 评分≥4.4）" }}
      </button>
    </header>
    <template v-if="hasEvidence">
      <p class="brand-quadrant-opportunity">{{ pricePercentileLabel }}</p>
      <p class="brand-quadrant-opportunity">{{ opportunityLabel }}</p>
      <div class="brand-quadrant-grid">
        <article v-for="card in cards" :key="card.key" class="brand-quadrant-card" :class="card.tone">
          <h3>{{ card.label }} <strong>{{ card.brands.length }}</strong></h3>
          <small>{{ formatStat(card.stat) }}</small>
          <p>{{ card.brands.slice(0, 6).join("、") || "—" }}</p>
        </article>
      </div>
    </template>
    <p v-else class="brand-quadrant-opportunity">当前类目暂无同时具备价格与评分的品牌</p>
  </section>
</template>
