<script setup lang="ts">
import { computed, ref } from "vue";
import { storeToRefs } from "pinia";
import { ExternalLink, X } from "@lucide/vue";
import { useCategoryStore } from "../../stores/category";
import { formatCompactCount, formatCount, iceTypeLabel, imgFallback } from "../../utils/formatters";
import ListingAssetChips from "../ListingAssetChips.vue";
import PriceTimelineCard from "../action-center/PriceTimelineCard.vue";
import type { BestsellerRankSnapshot, RatingDistribution } from "@amazon-monitor/shared";
import { formatMoneyForMarketplace } from "../../utils/marketplace-money";
import { useDialogA11y } from "../../composables/useDialogA11y";

const props = defineProps<{
  asin: string | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const store = useCategoryStore();
const { categoryDetail, priceHistory, activityEvents } = storeToRefs(store);

const snapshot = computed<BestsellerRankSnapshot | null>(() => {
  if (!props.asin || !categoryDetail.value?.snapshots) return null;
  return categoryDetail.value.snapshots.find((s) => s.asin === props.asin) ?? null;
});

const asinPriceHistory = computed(() =>
  props.asin ? priceHistory.value.filter((p) => p.asin === props.asin) : []
);

const asinActivityEvents = computed(() =>
  props.asin ? activityEvents.value.filter((e) => e.asin === props.asin) : []
);

const productUrl = computed(() => {
  return snapshot.value?.productUrl ?? null;
});

const drawerRef = ref<HTMLElement | null>(null);
useDialogA11y({
  open: () => Boolean(props.asin && snapshot.value),
  onClose: () => emit("close"),
  containerRef: drawerRef
});

function openProduct(): void {
  if (productUrl.value) {
    window.open(productUrl.value, "_blank", "noopener,noreferrer");
  }
}

function couponLabel(item: BestsellerRankSnapshot): string {
  const parts: string[] = [];
  if (item.couponText) parts.push(item.couponText);
  // Coupon amounts are marketplace money: `-$ 12.00` is wrong on amazon.de.
  if (item.couponValue && item.couponValue > 0) parts.push(`-${formatMoneyForMarketplace(item.couponValue, item.marketplace)}`);
  if (item.couponRate && item.couponRate > 0) parts.push(`-${(item.couponRate * 100).toFixed(0)}%`);
  return parts.length ? parts.join(" / ") : "-";
}

/** 5★→1★ order, as the ratings histogram is read top-down. */
function ratingRows(distribution: RatingDistribution): Array<{ star: number; percent: number }> {
  return [
    { star: 5, percent: distribution.fiveStar },
    { star: 4, percent: distribution.fourStar },
    { star: 3, percent: distribution.threeStar },
    { star: 2, percent: distribution.twoStar },
    { star: 1, percent: distribution.oneStar }
  ];
}
</script>

<template>
  <div v-if="asin && snapshot" class="drawer-backdrop" @click="emit('close')"></div>
  <aside
    v-if="asin && snapshot"
    ref="drawerRef"
    class="product-drawer"
    role="dialog"
    aria-modal="true"
    aria-label="商品详情"
    tabindex="-1"
    @click.stop
  >
    <button class="icon-button drawer-close" type="button" aria-label="关闭" @click="emit('close')">
      <X :size="18" />
    </button>

    <!-- Header: image + ASIN/title/brand -->
    <div class="drawer-product">
      <img
        v-if="snapshot.imageUrl"
        class="drawer-image"
        :src="snapshot.imageUrl"
        :alt="snapshot.title"
        loading="lazy"
        decoding="async"
        @error="imgFallback"
      />
      <div v-else class="drawer-image-fallback drawer-image-fallback--large">无图片</div>
      <div class="drawer-product-info">
        <strong>{{ snapshot.asin }}</strong>
        <span v-if="snapshot.cardBadge" class="drawer-badge">{{ snapshot.cardBadge }}</span>
        <h2>{{ snapshot.title }}</h2>
        <span class="drawer-tag">{{ snapshot.brand || "未知品牌" }}</span>
      </div>
    </div>

    <!-- Stats grid -->
    <div class="drawer-stats">
      <article>
        <span>排名</span>
        <strong>#{{ snapshot.rank }}</strong>
      </article>
      <article>
        <span>价格</span>
        <strong>{{ formatMoneyForMarketplace(snapshot.currentPrice, snapshot.marketplace) }}</strong>
      </article>
      <article>
        <span>评分</span>
        <strong>{{ snapshot.rating || "-" }}</strong>
      </article>
      <article>
        <span>Review 数</span>
        <strong>{{ formatCount(snapshot.reviewCount) }}</strong>
      </article>
      <article>
        <span>BSR 排名</span>
        <strong>{{ snapshot.bsrRank ? `#${snapshot.bsrRank}` : "-" }}</strong>
      </article>
      <article>
        <span>BSR 类目</span>
        <strong>{{ snapshot.bsrCategory || "-" }}</strong>
      </article>
      <article>
        <span>ICE 类型</span>
        <strong>{{ iceTypeLabel(snapshot.iceType) }}</strong>
      </article>
      <article>
        <span>近月购</span>
        <strong>{{ snapshot.boughtInPastMonth ? `${formatCompactCount(snapshot.boughtInPastMonth)}+` : "-" }}</strong>
      </article>
      <article>
        <span>库存</span>
        <strong>{{ snapshot.availabilityText || "-" }}</strong>
      </article>
      <article v-if="snapshot.dateFirstAvailable">
        <span>上架时间</span>
        <strong>{{ snapshot.dateFirstAvailable }}</strong>
      </article>
      <article>
        <span>Prime</span>
        <strong>{{ snapshot.isPrime ? "是" : "否" }}</strong>
      </article>
    </div>

    <!-- Listing assets: A+ module / video / brand story -->
    <div v-if="snapshot.detailCollectedAt" class="drawer-section">
      <h3>Listing 资产</h3>
      <ListingAssetChips :flags="snapshot" />
    </div>

    <!-- Seller / shipper -->
    <div v-if="snapshot.sellerText" class="drawer-section">
      <h3>卖家 / 配送</h3>
      <p>{{ snapshot.sellerText }}</p>
    </div>

    <!-- Rating histogram -->
    <div v-if="snapshot.ratingDistribution" class="drawer-section">
      <h3>评分分布</h3>
      <ul class="rating-bars">
        <li v-for="row in ratingRows(snapshot.ratingDistribution)" :key="row.star">
          <span class="rating-star">{{ row.star }}★</span>
          <span class="rating-track"><span class="rating-fill" :style="{ width: `${row.percent}%` }"></span></span>
          <span class="rating-percent">{{ row.percent }}%</span>
        </li>
      </ul>
    </div>

    <!-- Deal badge -->
    <div v-if="snapshot.dealBadge" class="drawer-section">
      <h3>Deal</h3>
      <p>{{ snapshot.dealBadge }}</p>
    </div>

    <!-- Coupon info -->
    <div v-if="snapshot.couponText || snapshot.couponValue || snapshot.couponRate" class="drawer-section">
      <h3>Coupon</h3>
      <p>{{ couponLabel(snapshot) }}</p>
    </div>

    <!-- Activity events -->
    <div v-if="asinActivityEvents.length" class="drawer-section">
      <h3>近期活动 ({{ asinActivityEvents.length }})</h3>
      <ul>
        <li v-for="event in asinActivityEvents" :key="event.id">
          <small>{{ event.eventDate }}</small>
          <strong>{{ event.eventType }}</strong>
          <span v-if="event.eventSummary"> — {{ event.eventSummary }}</span>
        </li>
      </ul>
    </div>

    <!-- Price timeline -->
    <PriceTimelineCard
      v-if="asin"
      class="drawer-section"
      :rows="asinPriceHistory"
      :loading="false"
      :asin="asin"
      :category-id="snapshot.categoryId"
    />

    <!-- Open Amazon button -->
    <button v-if="productUrl" class="drawer-link" type="button" @click="openProduct">
      <ExternalLink :size="16" />
      <span>打开 Amazon</span>
    </button>
  </aside>
</template>

<style scoped>
.drawer-backdrop {
  background: rgba(15, 23, 42, 0.32);
  inset: 0;
  position: fixed;
  z-index: 40;
}

.product-drawer {
  background: #ffffff;
  border-left: 1px solid var(--apple-separator);
  bottom: 0;
  box-shadow: -12px 0 32px rgba(15, 23, 42, 0.14);
  overflow-y: auto;
  padding: 22px;
  position: fixed;
  right: 0;
  top: 0;
  width: min(520px, 100vw);
  z-index: 41;
}

.drawer-close {
  position: absolute;
  right: 14px;
  top: 14px;
}

.drawer-product {
  display: grid;
  gap: 14px;
  grid-template-columns: 96px minmax(0, 1fr);
  padding-right: 32px;
}

.drawer-image {
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  height: 96px;
  object-fit: contain;
  width: 96px;
}

.drawer-image-fallback {
  align-items: center;
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  color: var(--apple-label-tertiary);
  display: flex;
  font-size: 12px;
  justify-content: center;
}

.drawer-image-fallback--large {
  height: 96px;
  width: 96px;
}

.drawer-product-info {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.drawer-product-info strong {
  color: var(--apple-label-tertiary);
  font-size: 12px;
}

.drawer-product-info h2 {
  color: var(--apple-label);
  font-size: 16px;
  line-height: 1.3;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drawer-tag {
  background: var(--apple-blue-tint);
  border-radius: 999px;
  color: var(--apple-blue-active);
  display: inline-block;
  font-size: 11px;
  padding: 4px 8px;
  width: fit-content;
}

.drawer-badge {
  background: var(--apple-fill-tertiary);
  border-radius: 6px;
  color: var(--apple-label-secondary);
  display: inline-block;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  width: fit-content;
}

.rating-bars {
  display: grid;
  gap: 6px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.rating-bars li {
  align-items: center;
  display: grid;
  gap: 8px;
  grid-template-columns: 28px minmax(0, 1fr) 38px;
}

.rating-star {
  color: var(--apple-label-secondary);
  font-size: 11.5px;
  font-weight: 600;
}

.rating-track {
  background: var(--apple-fill-tertiary);
  border-radius: 4px;
  height: 6px;
  overflow: hidden;
}

.rating-fill {
  background: var(--apple-orange);
  border-radius: 4px;
  display: block;
  height: 100%;
}

.rating-percent {
  color: var(--apple-label-secondary);
  font-size: 11.5px;
  text-align: right;
}

.drawer-stats {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  margin-top: 18px;
}

.drawer-stats article {
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  padding: 10px;
}

.drawer-stats span {
  color: var(--apple-label-tertiary);
  display: block;
  font-size: 12px;
}

.drawer-stats strong {
  color: var(--apple-label);
  font-size: 14px;
  font-weight: 700;
  margin-top: 4px;
}

.drawer-section {
  border-top: 1px solid var(--apple-separator);
  margin-top: 18px;
  padding-top: 16px;
}

.drawer-section h3 {
  color: var(--apple-label);
  font-size: 15px;
  margin: 0 0 10px;
}

.drawer-section p {
  color: var(--apple-label-secondary);
  font-size: 13px;
  margin: 0;
}

.drawer-section ul {
  color: var(--apple-label-secondary);
  font-size: 13px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.drawer-section li {
  align-items: baseline;
  display: flex;
  gap: 8px;
  line-height: 1.6;
}

.drawer-section li small {
  color: var(--apple-label-tertiary);
  flex-shrink: 0;
  font-size: 11px;
}

.drawer-link {
  align-items: center;
  background: var(--apple-label);
  border: none;
  border-radius: 8px;
  color: #ffffff;
  cursor: pointer;
  display: flex;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  gap: 8px;
  justify-content: center;
  margin-top: 18px;
  padding: 10px 14px;
  width: 100%;
}

.drawer-link:hover {
  background: var(--apple-label);
}

.drawer-link:focus-visible {
  outline: 2px solid var(--apple-blue);
  outline-offset: 2px;
}
</style>
