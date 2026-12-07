<script setup lang="ts">
import { CalendarDays, ExternalLink, Star, StarOff } from "@lucide/vue";
import { ElButton, ElOption, ElPagination, ElSelect, ElTag, ElTooltip } from "element-plus";
import { computed, ref, watch } from "vue";
import type { AsinWatchLevel, AsinWatchState, CompetitorPoolItem } from "@amazon-monitor/shared";
import {
  categoryLabel,
  competitorSourceLabel,
  competitorTierLabel,
  formatCompactCount,
  formatCount,
  iceTypeLabel,
  imgFallback,
  promoText,
  statusText
} from "../utils/formatters";
import { validCouponText, validDealBadge } from "../utils/formatters-promotions";
import {
  competitorWatchLevel,
  competitorWatchLevelOptions,
  findCompetitorWatchState,
  normalizeCompetitorWatchLevel
} from "../utils/competitorWatchState";
import { useWriteAccess } from "../composables/useWriteAccess";
import { activateRowOnKey } from "../utils/interactive-row";
import { isNewListing, listingAgeDays } from "../utils/listing-age";
import { formatMoneyForMarketplace } from "../utils/marketplace-money";

interface Props {
  visibleCompetitors: CompetitorPoolItem[];
  selectedCompetitor: CompetitorPoolItem | null;
  watchStates: AsinWatchState[];
  watchStateUpdatingAsin: string | null;
}

interface Emits {
  (e: "open-competitor-drawer", item: CompetitorPoolItem): void;
  (e: "toggle-key-competitor", item: CompetitorPoolItem): void;
  (e: "set-watch-state", item: CompetitorPoolItem, level: AsinWatchLevel): void;
  (e: "open-product-activity-calendar", item: CompetitorPoolItem): void;
  (e: "open-amazon", item: CompetitorPoolItem): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();
const { canWrite: canManageCompetitors } = useWriteAccess("manage_competitors");

/** 整池 1000+ 行的全量渲染拖慢了筛选、排序和滚动，按页切片只渲染 25 行。 */
const PAGE_SIZE = 25;
const currentPage = ref(1);
const tableWrap = ref<HTMLElement | null>(null);
const totalPages = computed(() => Math.max(1, Math.ceil(props.visibleCompetitors.length / PAGE_SIZE)));
const pagedCompetitors = computed(() => {
  const start = (currentPage.value - 1) * PAGE_SIZE;
  return props.visibleCompetitors.slice(start, start + PAGE_SIZE);
});

/* 筛选后行数变少时把页码夹回去，避免停在空页。 */
watch(totalPages, (pages) => {
  if (currentPage.value > pages) currentPage.value = pages;
});

function changePage(page: number): void {
  currentPage.value = page;
  tableWrap.value?.scrollTo({ top: 0 });
}

function watchStateFor(item: CompetitorPoolItem): AsinWatchState | null {
  return findCompetitorWatchState(props.watchStates, item.asin);
}

function watchLevelFor(item: CompetitorPoolItem): AsinWatchLevel {
  return competitorWatchLevel(watchStateFor(item));
}

function updateWatchLevel(item: CompetitorPoolItem, value: unknown): void {
  if (!canManageCompetitors.value) return;
  emit("set-watch-state", item, normalizeCompetitorWatchLevel(value));
}

function promoLabel(item: CompetitorPoolItem): string | null {
  if (validDealBadge(item.dealBadge)) return "价格活动";
  if (validCouponText(item.couponText)) return "促销中";
  return null;
}

/** Everything the dense product cell cannot fit is at least reachable via the tooltip. */
function productCellTitle(item: CompetitorPoolItem): string {
  const parts = [
    `${item.brand || "未知品牌"} · ${iceTypeLabel(item.iceType)} · ${competitorSourceLabel(item.sourceType)}`
  ];
  if (item.cardBadge) parts.push(item.cardBadge);
  if (item.boughtInPastMonth) parts.push(`近月购 ${formatCompactCount(item.boughtInPastMonth)}+`);
  const ageDays = listingAgeDays(item.dateFirstAvailable);
  if (ageDays !== null) parts.push(`上架 ${item.dateFirstAvailable}（${ageDays} 天）`);
  return parts.join(" · ");
}

</script>

<template>
  <div ref="tableWrap" class="table-wrap compact-scroll competitor-pool-wrap">
    <table>
      <thead>
        <tr>
          <th>商品信息</th>
          <th>分层</th>
          <th>类目排名</th>
          <th class="price-col">最新价格</th>
          <th class="rating-col">评分/评论</th>
          <th class="status-col">优先级/状态</th>
          <th class="link-col">操作</th>
        </tr>
      </thead>
      <tbody>
        <!-- Focusable row: Enter/Space open the competitor drawer. No role
             override — the row must stay a row inside the table. -->
        <tr
          v-for="item in pagedCompetitors"
          :key="item.asin"
          :class="{ selected: selectedCompetitor?.asin === item.asin }"
          tabindex="0"
          @click="emit('open-competitor-drawer', item)"
          @keydown="activateRowOnKey($event, () => emit('open-competitor-drawer', item))"
        >
          <td
            class="product-cell"
            :title="productCellTitle(item)"
          >
            <div class="product-cell-content">
              <img :src="item.imageUrl" :alt="item.title" loading="lazy" decoding="async" @error="imgFallback" />
              <div class="product-cell-copy">
                <div class="product-cell-head">
                  <strong>{{ item.asin }}</strong>
                  <span v-if="promoText(item) !== '-'" class="promo-inline competitor-promo" :title="promoText(item)">促销</span>
                  <span v-else-if="item.cardBadge" class="promo-inline competitor-promo" :title="item.cardBadge">推荐</span>
                  <span
                    v-if="isNewListing(item.dateFirstAvailable)"
                    class="promo-inline competitor-promo"
                    :title="`上架 ${item.dateFirstAvailable}`"
                  >新品</span>
                </div>
                <span class="product-cell-title">{{ item.title }}</span>
              </div>
            </div>
          </td>
          <td class="tier-col">
            <ElTag effect="light" round>{{ competitorTierLabel(item.competitorTier) }}</ElTag>
            <small>{{ iceTypeLabel(item.iceType) }}</small>
          </td>
          <td>
            {{ item.latestCategoryRank ? `#${item.latestCategoryRank}` : "-" }}
            <small>{{ categoryLabel(item.latestCategoryName) }}</small>
          </td>
          <td class="price-col">{{ formatMoneyForMarketplace(item.latestPrice, item.marketplace) }}</td>
          <td class="rating-col">
            <span class="rating-value">{{ formatCount(item.latestReviewCount) }}</span>
            <small>评论</small>
          </td>
          <td class="status-col">
            <div class="watch-priority" @click.stop>
              <ElSelect
                class="watch-select"
                size="small"
                :model-value="watchLevelFor(item)"
                :aria-label="`${item.asin} 的竞品等级`"
                :disabled="!canManageCompetitors || watchStateUpdatingAsin === item.asin"
                :loading="watchStateUpdatingAsin === item.asin"
                @update:model-value="updateWatchLevel(item, $event)"
              >
                <ElOption
                  v-for="option in competitorWatchLevelOptions"
                  :key="option.value"
                  :label="option.label"
                  :value="option.value"
                />
              </ElSelect>
              <ElTag v-if="promoLabel(item)" type="warning" effect="light" round>{{ promoLabel(item) }}</ElTag>
              <ElTag v-if="item.status === 'ignored'" type="info" effect="light" round>{{ statusText(item.status) }}</ElTag>
            </div>
          </td>
          <td class="link-col">
            <ElTooltip content="切换重点竞品" placement="top">
              <ElButton circle text class="table-icon-button" :aria-label="`切换 ${item.asin} 的重点竞品标记`" :disabled="!canManageCompetitors" @click.stop="emit('toggle-key-competitor', item)">
                <Star v-if="item.isKeyCompetitor" :size="17" />
                <StarOff v-else :size="17" />
              </ElButton>
            </ElTooltip>
            <ElTooltip content="打开活动日历" placement="top">
              <ElButton circle text class="table-icon-button" :aria-label="`打开 ${item.asin} 的活动日历`" @click.stop="emit('open-product-activity-calendar', item)">
                <CalendarDays :size="17" />
              </ElButton>
            </ElTooltip>
            <ElTooltip content="打开 Amazon" placement="top">
              <ElButton circle text class="table-icon-button" :aria-label="`在 Amazon 打开 ${item.asin}`" @click.stop="emit('open-amazon', item)">
                <ExternalLink :size="17" />
              </ElButton>
            </ElTooltip>
          </td>
        </tr>
      </tbody>
    </table>
    <div v-if="visibleCompetitors.length > PAGE_SIZE" class="table-pager">
      <span class="table-pager-count">
        共 {{ formatCount(visibleCompetitors.length) }} 个竞品 · 第 {{ currentPage }}/{{ totalPages }} 页
      </span>
      <ElPagination
        size="small"
        background
        layout="prev, pager, next"
        :current-page="currentPage"
        :page-size="PAGE_SIZE"
        :total="visibleCompetitors.length"
        @current-change="changePage"
      />
    </div>
  </div>
</template>

<style scoped>
.rating-value {
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.rating-col small {
  /* WCAG: the 10.5px caption needs 4.5:1; the muted token only reaches
     ~3.6:1 on white rows. */
  color: var(--apple-label-secondary);
  display: block;
  font-size: 10.5px;
  margin-top: 1px;
}

/*
 * 优先级标签 + 关注状态下拉在同一格里。
 * 原来用 flex-wrap: nowrap + white-space: nowrap，标签文案
 * （如「普通竞品价格活动」）与 92px 下拉加起来超过列宽 38px，
 * 直接画到相邻列上。
 *
 * 改用单行 + 标签收缩省略：标签可缩到 0，下拉保持 92px，
 * 行高不受影响（换行方案会把行高从 52px 顶到 59px）。
 */
.watch-priority {
  align-items: center;
  display: flex;
  flex-wrap: nowrap;
  gap: 4px;
  min-width: 0;
}

.watch-priority :deep(.el-tag) {
  flex: 0 1 auto;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
}

.watch-priority :deep(.el-tag__content) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.watch-select {
  width: 92px;
  flex: 0 0 auto;
  max-width: 100%;
}

.table-icon-button {
  color: var(--apple-label-secondary);
}

.table-icon-button:hover {
  color: var(--apple-blue);
}

/* The product cell is the only tall one in this table: a 28px thumbnail
   beside a three-line copy keeps the row at 44px. */
.product-cell-content {
  align-items: center;
  display: flex;
  gap: 8px;
  min-width: 0;
}

.product-cell-copy {
  min-width: 0;
}

.product-cell-head {
  align-items: center;
  display: flex;
  gap: 6px;
  min-width: 0;
}

.product-cell-copy strong {
  display: block;
  overflow: hidden;
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.product-cell-title {
  display: -webkit-box !important;
  overflow: hidden;
  margin-top: 0 !important;
  color: var(--text-secondary) !important;
  font-size: 10.5px !important;
  line-height: 1.3 !important;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
}

.product-cell {
  padding-top: 4px !important;
  padding-bottom: 4px !important;
}

.tier-col small {
  display: block;
  margin-top: 2px;
  /* WCAG: the 10px ice-type caption needs 4.5:1; the muted token only
     reaches ~3.5:1 on the row tint. */
  color: var(--apple-label-secondary);
  font-size: 10px;
  line-height: 1.3;
}

.product-cell-head .promo-inline {
  flex: 0 0 auto;
  color: var(--apple-teal) !important;
  font-size: 10px !important;
  font-weight: 700;
  margin-top: 0 !important;
}

/* 分页条贴住 620px 滚动容器的底边，翻页后不用再滚回去找页码。 */
.table-pager {
  align-items: center;
  background: var(--bg-surface);
  border-top: 1px solid var(--apple-separator);
  bottom: 0;
  display: flex;
  gap: 8px;
  justify-content: space-between;
  padding: 6px 8px;
  position: sticky;
  z-index: 1;
}

.table-pager-count {
  color: var(--apple-label-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
</style>
