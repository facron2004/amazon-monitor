<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { Check, ChevronLeft, ChevronRight, ExternalLink, Plus, RefreshCw } from "@lucide/vue";
import { useWriteAccess } from "../composables/useWriteAccess";
import type { CategoryRankWindow, DealCouponChoice } from "../stores/category";
import { useCategoryStore } from "../stores/category";
import { openCategoryProductByAsin } from "../utils/open-category-product";
import { formatCompactCount, formatCount, iceTypeLabel, imgFallback, promoText } from "../utils/formatters";
import { snapshotProvenanceLabel, snapshotSyncedAtLabel } from "../utils/snapshotProvenance";
import { formatMoneyForMarketplace } from "../utils/marketplace-money";
import { activateRowOnKey } from "../utils/interactive-row";

const emit = defineEmits<{
  selectAsin: [asin: string];
}>();

const store = useCategoryStore();
const {
  categoryDataDate,
  categoryDetail,
  categoryBrandOptions,
  categoryIceTypeOptions,
  categoryProductQuery,
  categoryBrandFilter,
  iceTypeFilter,
  dealCouponFilter,
  categoryRankWindow,
  bsrTablePage,
  bsrTablePageSize,
  competitorPoolUpdatingAsin,
  selectedCategoryId
} = storeToRefs(store);
const { canWrite: canManageCompetitors } = useWriteAccess("manage_competitors");
const poolActionError = ref("");

const DEAL_COUPON_OPTIONS: { value: DealCouponChoice; label: string }[] = [
  { value: "all", label: "全部 Deal/Coupon" },
  { value: "with-promotion", label: "有活动" },
  { value: "coupon-only", label: "仅 Coupon" },
  { value: "deal-only", label: "仅 Deal" }
];

const RANK_WINDOW_OPTIONS: { value: CategoryRankWindow; label: string }[] = [
  { value: "top100", label: "Top 100" },
  { value: "top50", label: "Top 50" },
  { value: "top20", label: "Top 20" },
  { value: "all", label: "全部" }
];

const paged = computed(() => store.pagedCategorySnapshots);
const total = computed(() => paged.value.total);
const pageCount = computed(() => paged.value.pageCount);
const latestSnapshot = computed(() => categoryDetail.value?.snapshots[0]);
const breakoutAsins = computed(() => new Set(
  categoryDetail.value?.signals
    .filter((signal) => signal.signalType === "new_product_breakout" && signal.asin)
    .map((signal) => signal.asin as string) ?? []
));

watch(
  [categoryProductQuery, categoryBrandFilter, iceTypeFilter, dealCouponFilter, categoryRankWindow],
  () => {
    if (bsrTablePage.value !== 1) {
      store.setBsrTablePage(1);
    }
  }
);

function handleQueryInput(event: Event): void {
  const target = event.target as HTMLInputElement;
  store.categoryProductQuery = target.value.trim();
}

function handleBrandChange(event: Event): void {
  store.categoryBrandFilter = (event.target as HTMLSelectElement).value;
}

function handleIceTypeChange(event: Event): void {
  store.iceTypeFilter = (event.target as HTMLSelectElement).value;
}

function handleDealCouponChange(event: Event): void {
  store.dealCouponFilter = (event.target as HTMLSelectElement).value as DealCouponChoice;
}

function handleRankWindowChange(event: Event): void {
  store.categoryRankWindow = (event.target as HTMLSelectElement).value as CategoryRankWindow;
}

function handlePageSizeChange(event: Event): void {
  const value = Number((event.target as HTMLSelectElement).value);
  if (!Number.isNaN(value) && value > 0) {
    store.setBsrTablePageSize(value);
  }
}

function gotoPage(page: number): void {
  store.setBsrTablePage(page);
}

function handleRefresh(): void {
  store.setBsrTablePage(1);
}

function handleSelectRow(item: { asin: string }): void {
  emit("selectAsin", item.asin);
}

function handleOpenProduct(asin: string): void {
  openCategoryProductByAsin(asin, selectedCategoryId.value);
}

function rankChangeLabel(change: number | null | undefined): string {
  if (change === null || change === undefined) return "7日 -";
  if (change === 0) return "7日 持平";
  return `7日 ${change > 0 ? "+" : ""}${change}`;
}

/** The dense row only shows 「推荐」; the badge name and monthly purchases live in the tooltip. */
function badgeTitle(item: { cardBadge?: string | null; boughtInPastMonth?: number | null }): string {
  const parts = [item.cardBadge ?? "推荐位"];
  if (item.boughtInPastMonth) parts.push(`近月购 ${formatCompactCount(item.boughtInPastMonth)}+`);
  return parts.join(" · ");
}

function rankChangeClass(change: number | null | undefined): string {
  if (!change) return "rank-history--flat";
  return change > 0 ? "rank-history--up" : "rank-history--down";
}

async function handleAddToCompetitorPool(asin: string): Promise<void> {
  poolActionError.value = "";
  try {
    await store.addCategoryCompetitor(asin);
  } catch (error) {
    poolActionError.value = error instanceof Error ? error.message : String(error);
  }
}
</script>

<template>
  <section id="category-board" class="panel dense-panel bsr-board-panel category-anchor">
    <div class="panel-head">
      <div class="panel-head-copy">
        <h2>BSR 榜单</h2>
        <p class="panel-caption">先按品牌和排名范围收敛，再交叉查看 Deal/Coupon、评分和 Review 体量。</p>
      </div>
      <span class="panel-head-meta">
        {{ categoryDataDate || "—" }} · 展示 {{ total }} / {{ categoryDetail?.snapshots.length ?? 0 }} 个 ASIN
      </span>
      <small class="panel-head-meta" :title="snapshotSyncedAtLabel(latestSnapshot)">
        {{ snapshotProvenanceLabel(latestSnapshot) }}
      </small>
    </div>
    <p v-if="poolActionError" class="bsr-board-error" role="alert">{{ poolActionError }}</p>

    <div class="panel-controls bsr-board-controls">
      <div class="bsr-board-search">
        <input
          :value="categoryProductQuery"
          placeholder="搜索 ASIN / 标题 / 品牌"
          @input="handleQueryInput"
        />
      </div>
      <select aria-label="按品牌筛选" :value="categoryBrandFilter" @change="handleBrandChange">
        <option value="all">全部品牌</option>
        <option v-for="brand in categoryBrandOptions" :key="brand" :value="brand">{{ brand }}</option>
      </select>
      <select aria-label="按冰型筛选" :value="iceTypeFilter" @change="handleIceTypeChange">
        <option value="all">全部 ICE TYPE</option>
        <option v-for="label in categoryIceTypeOptions" :key="label" :value="label">{{ label }}</option>
      </select>
      <select aria-label="按活动筛选" :value="dealCouponFilter" @change="handleDealCouponChange">
        <option v-for="option in DEAL_COUPON_OPTIONS" :key="option.value" :value="option.value">{{ option.label }}</option>
      </select>
      <select aria-label="按榜单范围筛选" :value="categoryRankWindow" @change="handleRankWindowChange">
        <option v-for="option in RANK_WINDOW_OPTIONS" :key="option.value" :value="option.value">{{ option.label }}</option>
      </select>
      <button type="button" class="bsr-board-refresh" title="重置筛选" @click="handleRefresh">
        <RefreshCw :size="14" />
        <span>重置</span>
      </button>
    </div>

    <div class="table-wrap compact-scroll bsr-board-scroll">
      <table>
        <thead>
          <tr>
            <th>排名</th>
            <th>商品信息</th>
            <th>品牌</th>
            <th class="ice-col">ICE 类型</th>
            <th class="price-col">价格</th>
            <th class="promo-col">Deal/Coupon</th>
            <th class="rating-col">评分</th>
            <th class="review-col">Review 数</th>
            <th class="pool-col">竞品池</th>
            <th class="link-col">操作</th>
          </tr>
        </thead>
        <tbody>
          <!-- Focusable row: Enter/Space behave like the click. No role
               override — a <tr> must stay a row for table navigation. -->
          <tr
            v-for="item in paged.rows"
            :key="item.asin"
            style="cursor: pointer"
            tabindex="0"
            @click="handleSelectRow(item)"
            @keydown="activateRowOnKey($event, () => handleSelectRow(item))"
          >
            <td>
              <div class="rank-cell">
                <strong>#{{ item.rank }}</strong>
                <small>昨日 {{ item.previousRank ? `#${item.previousRank}` : "-" }}</small>
                <small :class="rankChangeClass(item.sevenDayRankChange)" :title="item.sevenDayReferenceRank ? `7日前参考排名 #${item.sevenDayReferenceRank}` : '暂无7日前排名'">
                  {{ rankChangeLabel(item.sevenDayRankChange) }}
                </small>
              </div>
            </td>
            <td
              class="product-cell"
              :title="item.firstListedDate ? `上榜 ${item.daysListed} 天 · 首登 ${item.firstListedDate}` : undefined"
            >
              <div class="product-cell-content">
                <img :src="item.imageUrl" :alt="item.title" loading="lazy" decoding="async" @error="imgFallback" />
                <div class="bsr-product-copy">
                  <div class="bsr-product-head">
                    <strong>{{ item.asin }}</strong>
                    <small v-if="promoText(item) !== '-'" class="promo-inline" :title="promoText(item)">{{ promoText(item) }}</small>
                    <b v-if="item.cardBadge" class="bsr-badge-choice" :title="badgeTitle(item)">推荐</b>
                    <b v-if="item.isNewListing" class="bsr-new-badge">新品</b>
                  </div>
                  <span class="bsr-product-title">{{ item.title }}</span>
                </div>
              </div>
            </td>
            <td>{{ item.brand || "未知品牌" }}</td>
            <td class="ice-col">{{ iceTypeLabel(item.iceType) }}</td>
            <td class="price-col">{{ formatMoneyForMarketplace(item.currentPrice, item.marketplace) }}</td>
            <td class="promo-col" :title="promoText(item)">{{ promoText(item) }}</td>
            <td class="rating-col">{{ item.rating || "-" }}</td>
            <td class="review-col">{{ formatCount(item.reviewCount) }}</td>
            <td class="pool-col">
              <div class="pool-status-stack">
                <span v-if="breakoutAsins.has(item.asin)" class="pool-breakout">新品黑马</span>
                <span v-if="item.competitorPoolStatus === 'active'" class="pool-status pool-status--active">
                  <Check :size="13" /> 已入池
                </span>
                <button
                  v-else
                  type="button"
                  class="pool-add-button"
                  :disabled="!canManageCompetitors || competitorPoolUpdatingAsin === item.asin"
                  :title="canManageCompetitors ? '加入竞品池' : '当前角色无竞品管理权限'"
                  @click.stop="handleAddToCompetitorPool(item.asin)"
                >
                  <Plus :size="13" />
                  {{ competitorPoolUpdatingAsin === item.asin ? "加入中" : "加入" }}
                </button>
              </div>
            </td>
            <td class="link-col">
              <button class="icon-button" title="打开 Amazon" type="button" @click.stop="handleOpenProduct(item.asin)">
                <ExternalLink :size="17" />
              </button>
            </td>
          </tr>
          <tr v-if="paged.rows.length === 0">
            <td colspan="10" class="bsr-board-empty">当前筛选下没有 ASIN，试试放宽品牌或排名范围。</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="bsr-board-pager">
      <div class="bsr-board-pager-pages">
        <button type="button" class="pager-nav" aria-label="上一页" :disabled="paged.page <= 1" @click="gotoPage(paged.page - 1)">
          <ChevronLeft :size="14" />
        </button>
        <button
          v-for="page in pageCount"
          :key="page"
          type="button"
          :class="['pager-num', { 'pager-num--active': page === paged.page }]"
          @click="gotoPage(page)"
        >
          {{ page }}
        </button>
        <button type="button" class="pager-nav" aria-label="下一页" :disabled="paged.page >= pageCount" @click="gotoPage(paged.page + 1)">
          <ChevronRight :size="14" />
        </button>
      </div>
      <div class="bsr-board-pager-right">
        <label>
          <select aria-label="每页条数" :value="bsrTablePageSize" @change="handlePageSizeChange">
            <option v-for="size in [10, 20, 50, 100]" :key="size" :value="size">{{ size }} 条/页</option>
          </select>
        </label>
        <span class="pager-jump">
          跳至
          <input
            type="number"
            min="1"
            :max="pageCount"
            :value="paged.page"
            aria-label="跳转到页码"
            @change="(event) => gotoPage(Number((event.target as HTMLInputElement).value))"
          />
        </span>
        <span class="pager-meta">/ {{ pageCount }} 页</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.bsr-board-controls {
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0, 1.4fr) repeat(4, minmax(0, 1fr)) auto;
}

.bsr-board-refresh {
  align-items: center;
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  color: var(--text-secondary);
  cursor: pointer;
  display: inline-flex;
  font-size: 12px;
  font-weight: 600;
  gap: 4px;
  padding: 6px 10px;
}

.bsr-board-refresh:hover {
  background: var(--apple-canvas-sunken);
}

.bsr-board-empty {
  color: var(--text-muted);
  font-size: 12.5px;
  padding: 24px 12px;
  text-align: center;
}

.rank-cell {
  align-items: baseline;
  display: flex;
  flex-direction: row;
  gap: 6px;
  min-width: 92px;
  white-space: nowrap;
}

.rank-cell > strong {
  color: var(--text-primary);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.rank-cell > small {
  color: var(--apple-label-secondary);
  font-size: 10px;
  white-space: nowrap;
}

.rank-cell > .rank-history--up {
  color: var(--apple-green-text);
  font-weight: 600;
}

.rank-cell > .rank-history--down {
  color: var(--apple-red-text);
  font-weight: 600;
}

.bsr-product-copy {
  min-width: 0;
}

.bsr-product-head {
  align-items: center;
  display: flex;
  gap: 6px;
  min-width: 0;
}

/*
 * ASIN + 促销标签 + 新品徽章挤在同一行，列宽只有 111px。
 * strong 必须可收缩（flex: 1 1 auto + min-width: 0），
 * 标签也必须允许收缩，否则三者相加会撑破单元格并压到相邻列。
 */
.bsr-product-head strong {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--text-primary);
  font-size: 11.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bsr-product-head .promo-inline {
  flex: 0 1 auto;
  margin-top: 0;
  font-size: 10px;
  font-weight: 700;
  min-width: 0;
}

.bsr-new-badge {
  flex: 0 0 auto;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--apple-orange-tint);
  color: var(--apple-orange-text);
  font-size: 10px;
  white-space: nowrap;
}

.bsr-badge-choice {
  flex: 0 0 auto;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--apple-blue-tint);
  color: var(--apple-blue-active);
  font-size: 10px;
  white-space: nowrap;
}

.bsr-board-scroll .product-cell .bsr-product-title {
  display: -webkit-box;
  overflow: hidden;
  margin-top: 0;
  color: var(--text-secondary);
  font-size: 10.5px;
  line-height: 1.3;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
}

.listing-meta {
  align-items: center;
  color: var(--text-muted);
  display: flex;
  flex-wrap: wrap;
  font-size: 10.5px;
  gap: 4px 8px;
  margin-top: 3px;
}

.listing-meta b {
  background: var(--apple-orange-tint);
  border: 1px solid var(--apple-orange-tint);
  border-radius: 4px;
  color: var(--apple-orange-text);
  font-size: 10px;
  padding: 1px 4px;
}

.bsr-board-error {
  background: var(--apple-orange-tint);
  border: 1px solid var(--apple-orange-tint);
  border-radius: 6px;
  color: var(--apple-orange-text);
  font-size: 12px;
  margin: 0 0 8px;
  padding: 7px 10px;
}

.pool-status,
.pool-add-button {
  align-items: center;
  display: inline-flex;
  font-size: 12px;
  gap: 4px;
  white-space: nowrap;
}

.pool-status-stack {
  align-items: center;
  display: inline-flex;
  flex-direction: row;
  flex-wrap: wrap;
  gap: 4px;
}

.pool-breakout {
  color: var(--apple-orange-text);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.pool-status--active {
  color: var(--apple-green-text);
  font-weight: 600;
}

.pool-add-button {
  background: #ffffff;
  border: 1px solid var(--apple-blue-tint-strong);
  border-radius: 6px;
  color: var(--apple-blue);
  cursor: pointer;
  font-weight: 600;
  padding: 5px 8px;
}

.pool-add-button:hover:not(:disabled) {
  background: var(--apple-blue-tint);
}

.pool-add-button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.bsr-board-pager {
  align-items: center;
  display: flex;
  gap: 12px;
  justify-content: space-between;
  padding: 10px 4px 0;
}

.bsr-board-pager-pages {
  display: inline-flex;
  gap: 4px;
}

.pager-num,
.pager-nav {
  align-items: center;
  background: #ffffff;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-secondary);
  cursor: pointer;
  display: inline-flex;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  height: 26px;
  justify-content: center;
  min-width: 26px;
  padding: 0 8px;
}

.pager-num:hover,
.pager-nav:hover:not(:disabled) {
  background: var(--apple-canvas-sunken);
  color: var(--color-primary);
}

.pager-num--active {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: #ffffff;
}

.pager-num--active:hover {
  background: var(--color-primary);
  color: #ffffff;
}

.pager-nav:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.bsr-board-pager-right {
  align-items: center;
  display: inline-flex;
  gap: 10px;
}

.bsr-board-pager-right select {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  font-size: 12px;
  padding: 4px 6px;
}

.pager-jump {
  align-items: center;
  display: inline-flex;
  font-size: 12px;
  gap: 4px;
}

.pager-jump input {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  font-size: 12px;
  padding: 3px 6px;
  width: 48px;
}

.pager-meta {
  color: var(--text-muted);
  font-size: 12px;
}

@media (max-width: 960px) {
  .bsr-board-controls {
    grid-template-columns: 1fr 1fr;
  }
  .bsr-board-search {
    grid-column: 1 / -1;
  }
  .bsr-board-refresh {
    grid-column: 1 / -1;
  }
}

@media (max-width: 600px) {
  .bsr-board-pager {
    align-items: stretch;
    flex-direction: column;
  }

  .bsr-board-pager-pages {
    overflow-x: auto;
    padding-bottom: 2px;
  }

  .bsr-board-pager-right {
    justify-content: space-between;
    width: 100%;
  }
}
</style>
