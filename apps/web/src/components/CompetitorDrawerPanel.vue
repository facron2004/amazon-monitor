<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { CalendarDays, ExternalLink, Star, StarOff, X } from "@lucide/vue";
import { ElOption, ElSelect, ElTag } from "element-plus";
import type { AsinWatchLevel, AsinWatchState, CompetitorPoolItem, RatingDistribution } from "@amazon-monitor/shared";
import ListingAssetChips from "./ListingAssetChips.vue";
import { presentListingAssetChips } from "../utils/listing-assets";
import { listingAgeLabel } from "../utils/listing-age";
import {
  competitorSourceLabel,
  competitorTierLabel,
  formatCompactCount,
  formatCount,
  iceTypeLabel,
  imgFallback,
  validCouponText,
  validDealBadge
} from "../utils/formatters";
import {
  competitorWatchLabel,
  competitorWatchLevel,
  competitorWatchLevelOptions,
  competitorWatchTagType,
  findCompetitorWatchState,
  normalizeCompetitorWatchLevel
} from "../utils/competitorWatchState";
import { useCompetitorReviewSamples } from "../composables/useCompetitorReviewSamples";
import { useWriteAccess } from "../composables/useWriteAccess";
import { useDialogA11y } from "../composables/useDialogA11y";
import { formatMoneyForMarketplace } from "../utils/marketplace-money";

interface Props {
  selectedCompetitor: CompetitorPoolItem | null;
  watchStates: AsinWatchState[];
  watchStateUpdatingAsin: string | null;
}

interface Emits {
  (e: "close-competitor-drawer"): void;
  (e: "toggle-key-competitor", item: CompetitorPoolItem): void;
  (e: "set-watch-state", item: CompetitorPoolItem, level: AsinWatchLevel): void;
  (e: "open-product-activity-calendar", item: CompetitorPoolItem): void;
  (e: "open-amazon", item: CompetitorPoolItem): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();
const { canWrite: canManageCompetitors } = useWriteAccess("manage_competitors");

const selectedWatchState = computed(() => {
  const competitor = props.selectedCompetitor;
  return competitor ? findCompetitorWatchState(props.watchStates, competitor.asin) : null;
});
const selectedWatchLevel = computed(() => competitorWatchLevel(selectedWatchState.value));

/** Compact one-line star mix for the drawer (5★ 70% · 4★ 20% · …). */
function ratingShareText(distribution: RatingDistribution): string {
  return [
    [5, distribution.fiveStar],
    [4, distribution.fourStar],
    [3, distribution.threeStar],
    [2, distribution.twoStar],
    [1, distribution.oneStar]
  ]
    .map(([star, share]) => `${star}★ ${share}%`)
    .join(" · ");
}

const assetFlags = computed(() => ({
  hasAplusContent: props.selectedCompetitor?.hasAplusContent ?? null,
  hasVideo: props.selectedCompetitor?.hasVideo ?? null,
  hasBrandStory: props.selectedCompetitor?.hasBrandStory ?? null
}));
const assetsKnown = computed(() =>
  [assetFlags.value.hasAplusContent, assetFlags.value.hasVideo, assetFlags.value.hasBrandStory]
    .some((value) => value !== null && value !== undefined)
);
const assetsPresent = computed(() => presentListingAssetChips(assetFlags.value));

const {
  samples: reviewSamples,
  visibleSamples: visibleReviewSamples,
  negativeCount: negativeReviewCount,
  reviewThemes: reviewThemes,
  ownThemes: ownReviewThemes,
  ownReviewCount: ownReviewsCount,
  themeComparison: reviewThemeComparison,
  showNegativeOnly: showNegativeReviewsOnly,
  selectedThemeKey: selectedReviewThemeKey,
  toggleTheme: toggleReviewTheme,
  loading: reviewSamplesLoading,
  error: reviewSamplesError,
  load: loadReviewSamples
} = useCompetitorReviewSamples();

watch(
  () => props.selectedCompetitor?.asin ?? null,
  (asin) => {
    void loadReviewSamples(asin);
  },
  { immediate: true }
);

function reviewStars(rating: number): string {
  return "★".repeat(Math.max(0, Math.min(5, Math.round(rating)))) + "☆".repeat(Math.max(0, 5 - Math.round(rating)));
}

function updateWatchLevel(value: unknown): void {
  if (!props.selectedCompetitor || !canManageCompetitors.value) return;
  emit("set-watch-state", props.selectedCompetitor, normalizeCompetitorWatchLevel(value));
}

const drawerRef = ref<HTMLElement | null>(null);
useDialogA11y({
  open: () => props.selectedCompetitor !== null,
  onClose: () => emit("close-competitor-drawer"),
  containerRef: drawerRef
});
</script>

<template>
  <div v-if="selectedCompetitor" class="drawer-backdrop" @click="emit('close-competitor-drawer')"></div>
  <aside
    v-if="selectedCompetitor"
    ref="drawerRef"
    class="competitor-drawer"
    role="dialog"
    aria-modal="true"
    aria-label="竞品详情"
    tabindex="-1"
    @click.stop
  >
    <div class="drawer-head">
      <div class="drawer-product">
        <img :src="selectedCompetitor.imageUrl" :alt="selectedCompetitor.title" loading="lazy" decoding="async" @error="imgFallback" />
        <div>
          <strong>{{ selectedCompetitor.asin }}</strong>
          <span>{{ selectedCompetitor.title }}</span>
          <small
            v-if="validDealBadge(selectedCompetitor.dealBadge)"
            class="promo-inline"
            :title="validDealBadge(selectedCompetitor.dealBadge) ?? ''"
          >
            促销: {{ validDealBadge(selectedCompetitor.dealBadge) }}
          </small>
          <small
            v-else-if="validCouponText(selectedCompetitor.couponText)"
            class="promo-inline"
            :title="validCouponText(selectedCompetitor.couponText) ?? ''"
          >
            促销: {{ validCouponText(selectedCompetitor.couponText) }}
          </small>
        </div>
      </div>
      <button class="icon-button drawer-close" title="关闭" type="button" @click="emit('close-competitor-drawer')">
        <X :size="18" />
      </button>
    </div>

    <div class="drawer-stats">
      <article>
        <span>品牌</span>
        <strong>{{ selectedCompetitor.brand || "未知品牌" }}</strong>
      </article>
      <article>
        <span>冰型</span>
        <strong>{{ iceTypeLabel(selectedCompetitor.iceType) }}</strong>
      </article>
      <article>
        <span>来源</span>
        <strong>{{ competitorSourceLabel(selectedCompetitor.sourceType) }}</strong>
      </article>
      <article>
        <span>分层</span>
        <strong>{{ competitorTierLabel(selectedCompetitor.competitorTier) }}</strong>
      </article>
      <article>
        <span>观察优先级</span>
        <strong>
          <ElTag :type="competitorWatchTagType(selectedWatchLevel)" effect="light" round>
            {{ competitorWatchLabel(selectedWatchState) }}
          </ElTag>
        </strong>
      </article>
      <article>
        <span>类目排名</span>
        <strong>{{ selectedCompetitor.latestCategoryRank ? `#${selectedCompetitor.latestCategoryRank}` : "-" }}</strong>
        <small>{{ selectedCompetitor.latestCategoryName || "-" }}</small>
      </article>
      <article>
        <span>关键词排名</span>
        <strong>{{ selectedCompetitor.latestRank ? `#${selectedCompetitor.latestRank}` : "-" }}</strong>
        <small>{{ selectedCompetitor.appearKeywordCount }} 个关键词</small>
      </article>
      <article>
        <span>最新价 / 最低价</span>
        <strong>{{ formatMoneyForMarketplace(selectedCompetitor.latestPrice, selectedCompetitor.marketplace) }}</strong>
        <small>{{ formatMoneyForMarketplace(selectedCompetitor.lowestPrice, selectedCompetitor.marketplace) }}</small>
      </article>
      <article>
        <span>评论数</span>
        <strong>{{ formatCount(selectedCompetitor.latestReviewCount) }}</strong>
      </article>
      <article>
        <span>徽章 / 近月购</span>
        <strong>{{ selectedCompetitor.cardBadge || "-" }}</strong>
        <small>{{ selectedCompetitor.boughtInPastMonth ? `${formatCompactCount(selectedCompetitor.boughtInPastMonth)}+` : "-" }}</small>
      </article>
      <article>
        <span>BSR</span>
        <strong>{{ selectedCompetitor.latestBsrRank ? `#${selectedCompetitor.latestBsrRank}` : "-" }}</strong>
        <small>{{ selectedCompetitor.latestBsrCategory || "-" }}</small>
      </article>
    </div>

    <div v-if="selectedCompetitor.sellerText || selectedCompetitor.availabilityText" class="drawer-section">
      <h3>卖家 / 库存</h3>
      <p v-if="selectedCompetitor.sellerText">{{ selectedCompetitor.sellerText }}</p>
      <p v-if="selectedCompetitor.availabilityText">库存：{{ selectedCompetitor.availabilityText }}</p>
    </div>

    <div v-if="selectedCompetitor.ratingDistribution" class="drawer-section">
      <h3>评分分布</h3>
      <p>{{ ratingShareText(selectedCompetitor.ratingDistribution) }}</p>
    </div>

    <div class="drawer-section competitor-review-section">
      <h3>买家评论</h3>
      <p v-if="reviewSamplesLoading"><small>正在读取评论…</small></p>
      <p v-else-if="reviewSamplesError"><small>评论读取失败：{{ reviewSamplesError }}</small></p>
      <template v-else-if="reviewSamples.length > 0">
        <div class="competitor-review-head">
          <small>已采集 {{ reviewSamples.length }} 条 · 差评 {{ negativeReviewCount }} 条</small>
          <button type="button" class="review-filter" :class="{ active: showNegativeReviewsOnly }" @click="showNegativeReviewsOnly = !showNegativeReviewsOnly">
            只看差评
          </button>
        </div>
        <div v-if="reviewThemes.length > 0" class="competitor-review-themes">
          <button
            v-for="theme in reviewThemes"
            :key="theme.key"
            type="button"
            class="review-theme"
            :class="{ active: selectedReviewThemeKey === theme.key }"
            :title="`${theme.count} 条提及，其中差评 ${theme.negativeCount} 条（点击筛选）`"
            @click="toggleReviewTheme(theme.key)"
          >{{ theme.label }} ×{{ theme.count }}</button>
        </div>
        <div v-if="ownReviewThemes.length > 0" class="competitor-review-themes is-own">
          <small class="review-themes-label">我方近 90 天（{{ ownReviewsCount }} 条）</small>
          <span
            v-for="theme in ownReviewThemes"
            :key="`own-${theme.key}`"
            class="review-theme is-own"
            :title="`${theme.count} 条提及，其中差评 ${theme.negativeCount} 条`"
          >{{ theme.label }} ×{{ theme.count }}</span>
        </div>
        <p v-else class="review-themes-empty">
          <small>我方近 90 天暂无评论样本，可先在 Review VOC 中采集/导入</small>
        </p>
        <p v-if="reviewThemeComparison.gaps.length > 0" class="review-themes-gap">
          <small>竞品问题更集中：{{ reviewThemeComparison.gaps.map((gap) => `${gap.label} ×${gap.competitorCount}（我方 ${gap.ownCount}）`).join(" · ") }}</small>
        </p>
        <p v-else-if="reviewThemeComparison.advantages.length > 0" class="review-themes-gap is-own">
          <small>我方问题更集中：{{ reviewThemeComparison.advantages.map((gap) => `${gap.label} ×${gap.ownCount}（竞品 ${gap.competitorCount}）`).join(" · ") }}</small>
        </p>
        <ul class="competitor-review-list">
          <li v-for="sample in visibleReviewSamples.slice(0, 8)" :key="`${sample.reviewDate}-${sample.title}`">
            <div class="competitor-review-head">
              <span class="review-stars" :title="`${sample.rating} 星`">{{ reviewStars(sample.rating) }}</span>
              <small>{{ sample.reviewDate }}<template v-if="sample.verifiedPurchase"> · 已验证购买</template></small>
            </div>
            <strong>{{ sample.title || "(无标题)" }}</strong>
            <p class="review-snippet">{{ sample.body }}</p>
          </li>
        </ul>
        <p v-if="visibleReviewSamples.length === 0"><small>没有差评样本</small></p>
      </template>
      <p v-else><small>尚未采集到评论；运行 npm run collect:competitor-voc 后显示</small></p>
    </div>

    <!-- Asset flags and the listing date both come from the same detail read, but
         they are written by different collectors; show the section when either is
         known so a listing date is never hidden behind missing asset flags. -->
    <div v-if="assetsKnown || selectedCompetitor.dateFirstAvailable" class="drawer-section">
      <h3>Listing 资产</h3>
      <ListingAssetChips v-if="assetsPresent.length > 0" :flags="assetFlags" compact />
      <p v-else-if="assetsKnown"><small>未发现 A+ 内容 / 视频 / 品牌故事</small></p>
      <p v-if="selectedCompetitor.dateFirstAvailable">
        <small>上架时间：{{ listingAgeLabel(selectedCompetitor.dateFirstAvailable) ?? selectedCompetitor.dateFirstAvailable }}</small>
      </p>
    </div>

    <div class="drawer-section">
      <h3>运营观察层级</h3>
      <ElSelect
        class="drawer-watch-select"
        :model-value="selectedWatchLevel"
        :disabled="!canManageCompetitors || watchStateUpdatingAsin === selectedCompetitor.asin"
        :loading="watchStateUpdatingAsin === selectedCompetitor.asin"
        @update:model-value="updateWatchLevel"
      >
        <ElOption
          v-for="option in competitorWatchLevelOptions"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </ElSelect>
      <p v-if="selectedWatchState?.watchReason" class="watch-reason">{{ selectedWatchState.watchReason }}</p>
    </div>

    <div class="drawer-section">
      <h3>入池原因</h3>
      <ul v-if="selectedCompetitor.competitorReasons.length" class="reason-list">
        <li v-for="reason in selectedCompetitor.competitorReasons" :key="reason">{{ reason }}</li>
      </ul>
      <p v-else>-</p>
    </div>

    <div class="drawer-actions">
      <button type="button" :disabled="!canManageCompetitors" @click="emit('toggle-key-competitor', selectedCompetitor)">
        <Star v-if="selectedCompetitor.isKeyCompetitor" :size="17" />
        <StarOff v-else :size="17" />
        <span>{{ selectedCompetitor.isKeyCompetitor ? "取消重点标记" : "标记为重点" }}</span>
      </button>
      <button type="button" @click="emit('open-product-activity-calendar', selectedCompetitor)">
        <CalendarDays :size="17" />
        <span>活动日历</span>
      </button>
      <button class="primary" type="button" @click="emit('open-amazon', selectedCompetitor)">
        <ExternalLink :size="17" />
        <span>打开 Amazon</span>
      </button>
    </div>
  </aside>
</template>

<style scoped>
.drawer-watch-select {
  width: 100%;
}

.watch-reason {
  color: var(--text-muted);
  font-size: 12px;
  margin: 8px 0 0;
}
</style>
