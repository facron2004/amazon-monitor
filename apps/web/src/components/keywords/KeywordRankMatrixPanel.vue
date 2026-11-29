<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { ChevronLeft, ChevronRight, Search } from "@lucide/vue";
import type { KeywordRankMatrixProductKind } from "@amazon-monitor/shared";
import { useKeywordStore } from "../../stores/keyword";

type KindFilter = "all" | KeywordRankMatrixProductKind;

const store = useKeywordStore();
const { rankMatrix, rankMatrixLoading, rankMatrixError } = storeToRefs(store);
const query = ref("");
const kind = ref<KindFilter>("all");
const page = ref(1);
const pageSize = 10;

const filteredProducts = computed(() => {
  const normalized = query.value.trim().toLowerCase();
  return (rankMatrix.value?.products ?? []).filter((product) => {
    if (kind.value !== "all" && product.kind !== kind.value) return false;
    if (!normalized) return true;
    return [product.asin, product.title, product.brand ?? ""].some((value) => value.toLowerCase().includes(normalized));
  });
});

const pageCount = computed(() => Math.max(1, Math.ceil(filteredProducts.value.length / pageSize)));
const products = computed(() => filteredProducts.value.slice((page.value - 1) * pageSize, page.value * pageSize));

watch([query, kind], () => {
  page.value = 1;
});

const cellIndex = computed(() => new Map(
  (rankMatrix.value?.rows ?? []).map((row) => [
    row.keywordId,
    new Map(row.cells.map((cell) => [cell.productKey, cell]))
  ])
));

const rows = computed(() => (rankMatrix.value?.rows ?? []).map((row) => ({
  row,
  cells: products.value.map((product) => ({
    product,
    cell: cellIndex.value.get(row.keywordId)?.get(product.key) ?? null
  }))
})));

function rankLabel(rank: number | null): string {
  return rank === null ? "—" : `#${rank}`;
}

function changeLabel(change: number | null): string {
  if (change === null) return "7日 —";
  if (change === 0) return "7日 持平";
  return `7日 ${change > 0 ? "+" : ""}${change}`;
}
</script>

<template>
  <section class="panel rank-matrix-panel">
    <div class="panel-head matrix-head">
      <div>
        <h2>关键词排名矩阵</h2>
        <span v-if="rankMatrix?.date">
          快照 {{ rankMatrix.date }} · 昨日 {{ rankMatrix.previousDate }} · 7日前 {{ rankMatrix.sevenDayDate }}
        </span>
        <span v-else>暂无可用关键词快照</span>
      </div>
      <div class="matrix-legend">
        <span v-if="rankMatrix?.isFallback" class="matrix-stale">请求 {{ rankMatrix.requestedDate }}</span>
        <span title="当前采集器未返回 Amazon Choice 与 Best Seller 徽标">Choice / Best Seller 未采集</span>
      </div>
    </div>

    <div class="matrix-toolbar">
      <label class="matrix-search">
        <Search :size="15" />
        <input v-model="query" placeholder="搜索 ASIN、标题或品牌" />
      </label>
      <div class="matrix-segmented" aria-label="商品归属筛选">
        <button v-for="option in ([['all', '全部'], ['owned', '自营'], ['competitor', '竞品']] as const)" :key="option[0]" type="button" :class="{ active: kind === option[0] }" @click="kind = option[0]">
          {{ option[1] }}
        </button>
      </div>
      <div v-if="filteredProducts.length > pageSize" class="matrix-page-controls">
        <span>{{ (page - 1) * pageSize + 1 }}-{{ Math.min(page * pageSize, filteredProducts.length) }} / {{ filteredProducts.length }}</span>
        <button class="icon-button" type="button" title="上一组商品" :disabled="page === 1" @click="page--">
          <ChevronLeft :size="15" />
        </button>
        <button class="icon-button" type="button" title="下一组商品" :disabled="page === pageCount" @click="page++">
          <ChevronRight :size="15" />
        </button>
      </div>
    </div>

    <div v-if="rankMatrixLoading" class="matrix-state">正在聚合排名快照...</div>
    <div v-else-if="rankMatrixError" class="matrix-state matrix-error">{{ rankMatrixError }}</div>
    <div v-else-if="!rankMatrix?.date || rankMatrix.products.length === 0" class="matrix-state">
      当前快照中没有出现已登记的自营或竞品 ASIN。
    </div>
    <div v-else-if="products.length === 0" class="matrix-state">没有符合筛选条件的商品。</div>

    <div v-else class="matrix-scroll">
      <table class="rank-matrix-table">
        <thead>
          <tr>
            <th class="matrix-keyword-column">关键词</th>
            <th v-for="product in products" :key="product.key" class="matrix-product-column">
              <div class="matrix-product-head">
                <span :class="['matrix-kind', product.kind]">{{ product.kind === "owned" ? "自营" : "竞品" }}</span>
                <strong>{{ product.asin }}</strong>
                <small>{{ product.brand || "未知品牌" }}</small>
              </div>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in rows" :key="entry.row.keywordId">
            <th class="matrix-keyword-column" scope="row">
              <strong>{{ entry.row.keyword }}</strong>
              <small>{{ entry.row.categoryTag || entry.row.marketplace }}</small>
            </th>
            <td v-for="item in entry.cells" :key="item.product.key">
              <div v-if="item.cell" class="matrix-cell">
                <div class="matrix-ranks">
                  <strong>{{ rankLabel(item.cell.currentOrganicRank) }}</strong>
                  <span>昨日 {{ rankLabel(item.cell.previousOrganicRank) }}</span>
                  <span :class="{ positive: (item.cell.sevenDayRankChange ?? 0) > 0, negative: (item.cell.sevenDayRankChange ?? 0) < 0 }">
                    {{ changeLabel(item.cell.sevenDayRankChange) }}
                  </span>
                </div>
                <div class="matrix-signals">
                  <span v-if="item.cell.isSponsored" title="当前快照出现广告位">AD {{ rankLabel(item.cell.sponsoredRank) }}</span>
                  <span v-if="item.cell.hasBestsellerRank" title="采集到 BSR 排名记录">BSR</span>
                  <span v-if="item.cell.hasCoupon">Coupon</span>
                  <span v-if="item.cell.hasDeal">Deal</span>
                </div>
              </div>
              <span v-else class="matrix-empty">—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.rank-matrix-panel { padding: var(--density-panel-pad); }
.matrix-head { align-items: flex-start; }
.matrix-head > div:first-child { display: grid; gap: 3px; }
.matrix-head span { color: var(--apple-label-secondary); font-size: var(--text-xs); }
.matrix-legend { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 5px; }
.matrix-legend span { padding: 3px 6px; border: 1px solid var(--apple-separator); border-radius: var(--radius-control); background: var(--apple-canvas-sunken); color: var(--apple-label-secondary); font-size: 10.5px; }
.matrix-legend .matrix-stale { background: var(--apple-orange-tint); color: var(--apple-orange-text); }
.matrix-toolbar { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.matrix-search { display: flex; align-items: center; gap: 6px; width: min(320px, 100%); padding-left: 9px; border: 1px solid var(--apple-separator); border-radius: var(--radius-control); background: #ffffff; color: var(--apple-label-tertiary); }
.matrix-search input { min-height: var(--density-control-h); padding-left: 0; border: 0; box-shadow: none; }
.matrix-segmented { display: flex; padding: 2px; border-radius: var(--radius-control); background: var(--apple-canvas-sunken); }
.matrix-segmented button { min-height: 24px; padding: 0 10px; border: 0; box-shadow: none; background: transparent; font-size: 11.5px; }
.matrix-segmented button.active { background: #ffffff; color: var(--apple-blue); box-shadow: var(--shadow-sm); font-weight: 600; }
.matrix-page-controls { display: flex; align-items: center; gap: 4px; margin-left: auto; color: var(--apple-label-secondary); font-size: 11px; white-space: nowrap; }
.matrix-page-controls button { width: var(--density-icon-button-h); min-height: var(--density-icon-button-h); padding: 0; box-shadow: none; }
.matrix-state { display: grid; place-items: center; min-height: 88px; color: var(--apple-label-tertiary); font-size: 12.5px; }
.matrix-error { color: var(--apple-red-text); }
.matrix-scroll { overflow: auto; border: 1px solid var(--apple-separator); border-radius: var(--radius-card); }
.rank-matrix-table { width: max-content; min-width: 100%; border-collapse: separate; border-spacing: 0; }
.rank-matrix-table th, .rank-matrix-table td { padding: 5px 10px; }
.matrix-keyword-column { position: sticky; left: 0; z-index: 2; width: 168px; min-width: 168px; background: var(--apple-canvas-sunken); }
thead .matrix-keyword-column { z-index: 4; }
.matrix-keyword-column strong, .matrix-keyword-column small { display: block; }
.matrix-keyword-column strong { color: var(--apple-label); font-size: 12px; }
/* WCAG: the 10.5px site/market sub-line needs 4.5:1; the tertiary token only
   reaches ~3.2:1 on the sunken keyword column. */
.matrix-keyword-column small { margin-top: 2px; color: var(--apple-label-secondary); font-size: 10.5px; font-weight: 500; }
.matrix-product-column { width: 152px; min-width: 152px; }
.matrix-product-head { display: grid; gap: 2px; }
.matrix-product-head strong { color: var(--apple-label); font-size: 11.5px; }
.matrix-product-head small { overflow: hidden; color: var(--apple-label-secondary); font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.matrix-kind { width: max-content; padding: 2px 5px; border-radius: 4px; background: var(--apple-canvas-sunken); color: var(--apple-label-secondary); font-size: 10px; }
.matrix-kind.owned { background: var(--apple-blue-tint); color: var(--apple-blue-active); }
.matrix-cell { display: grid; gap: 5px; min-height: 44px; }
.matrix-ranks { display: grid; grid-template-columns: auto 1fr; gap: 1px 8px; align-items: baseline; }
.matrix-ranks strong { grid-row: span 2; color: var(--apple-label); font-size: 16px; font-variant-numeric: tabular-nums; }
/* WCAG: the 10px rank sub-lines need 4.5:1; the tertiary token only
   reaches ~3.6:1 on the white cells. */
.matrix-ranks span { color: var(--apple-label-secondary); font-size: 10px; white-space: nowrap; }
.matrix-ranks .positive { color: var(--apple-green-text); }
.matrix-ranks .negative { color: var(--apple-red-text); }
.matrix-signals { display: flex; flex-wrap: wrap; gap: 3px; }
.matrix-signals span { padding: 2px 4px; border-radius: 4px; background: var(--apple-canvas-sunken); color: var(--apple-label-secondary); font-size: 9px; font-weight: 700; }
.matrix-empty { color: var(--apple-label-quaternary); }
@media (max-width: 760px) {
  .matrix-toolbar { align-items: stretch; flex-direction: column; }
  .matrix-search { width: 100%; }
  .matrix-segmented button { flex: 1; }
  .matrix-page-controls { justify-content: flex-end; margin-left: 0; }
  .matrix-keyword-column { width: 132px; min-width: 132px; }
  .matrix-product-column { width: 140px; min-width: 140px; }
}
</style>
