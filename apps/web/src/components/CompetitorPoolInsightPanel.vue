<script setup lang="ts">
import {
  Lightbulb,
  ChevronRight,
  Flame,
  BadgePercent,
  Layers,
  ExternalLink,
  type LucideIcon,
} from "@lucide/vue";
import { storeToRefs } from "pinia";
import { useCompetitorStore } from "../stores/competitor";
import { openAmazonProduct } from "../utils/amazon-product-link";
import type { CompetitorPoolItem } from "@amazon-monitor/shared";

const store = useCompetitorStore();
const { competitorInsightSuggestion, yesterdayKpiDelta } = storeToRefs(store);

const emit = defineEmits<{
  (event: "open-insights", asin?: string): void;
}>();

function openAmazonByAsin(item: CompetitorPoolItem): void {
  openAmazonProduct({
    asin: item.asin,
    marketplace: item.marketplace,
    productUrl: item.latestProductUrl
  });
}

const TONE_ICON: Record<"price" | "activity" | "core" | "neutral", LucideIcon> =
  {
    price: Flame,
    activity: BadgePercent,
    core: Layers,
    neutral: Flame,
  };

function statDelta(
  tone: "price" | "activity" | "core" | "neutral",
): number | null {
  if (tone === "price") return yesterdayKpiDelta.value.priceActive;
  if (tone === "core") return yesterdayKpiDelta.value.core;
  return null;
}

function statDeltaText(
  tone: "price" | "activity" | "core" | "neutral",
): string {
  const delta = statDelta(tone);
  if (delta === null) return "较昨日 -";
  if (delta > 0) return `较昨日 +${delta}`;
  return `较昨日 ${delta}`;
}
</script>

<template>
  <aside class="competitor-insight">
    <header>
      <span class="competitor-insight-light">
        <Lightbulb :size="14" />
      </span>
      <strong>竞品洞察建议</strong>
    </header>

    <div class="competitor-insight-headline">
      <small>建议优先关注</small>
      <p>{{ competitorInsightSuggestion.headline }}</p>
      <p class="competitor-insight-body">
        {{ competitorInsightSuggestion.body }}
      </p>
    </div>

    <ul class="competitor-insight-stats">
      <li
        v-for="stat in competitorInsightSuggestion.stats"
        :key="stat.label"
        :class="`is-${stat.tone}`"
      >
        <span class="competitor-insight-stat-icon">
          <component :is="TONE_ICON[stat.tone]" :size="12" />
        </span>
        <div>
          <strong>{{ stat.value }}</strong>
          <small>{{ stat.label }}</small>
        </div>
        <em>{{ statDeltaText(stat.tone) }}</em>
      </li>
    </ul>

    <div
      v-if="competitorInsightSuggestion.topItems.length"
      class="competitor-insight-top"
    >
      <small>重点关注 ASIN</small>
      <ul>
        <li
          v-for="item in competitorInsightSuggestion.topItems"
          :key="item.asin"
        >
          <button
            type="button"
            class="competitor-insight-top-main"
            @click="emit('open-insights', item.asin)"
          >
            <span>
              <strong>{{ item.brand || "未知品牌" }}</strong>
              <small class="competitor-insight-asin">{{ item.asin }}</small>
            </span>
            <ChevronRight :size="14" />
          </button>
          <button
            type="button"
            class="competitor-insight-top-external"
            :aria-label="`在 Amazon 打开 ${item.asin}`"
            title="在 Amazon 打开"
            @click="openAmazonByAsin(item)"
          >
            <ExternalLink :size="13" />
          </button>
        </li>
      </ul>
    </div>

    <button
      type="button"
      class="competitor-insight-detail"
      @click="emit('open-insights')"
    >
      <span>进入核心竞品案卷</span>
      <ChevronRight :size="14" />
    </button>
  </aside>
</template>

<style scoped>
.competitor-insight {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: var(--density-panel-pad);
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-panel);
}

.competitor-insight header {
  align-items: center;
  display: flex;
  gap: 7px;
}

.competitor-insight header strong {
  color: var(--text-primary);
  font-size: 13px;
}

.competitor-insight-light {
  align-items: center;
  background: var(--apple-blue-tint);
  border-radius: 999px;
  color: var(--apple-blue);
  display: inline-flex;
  height: 22px;
  justify-content: center;
  width: 22px;
}

.competitor-insight-headline {
  padding: 8px 10px;
  background: var(--apple-blue-tint);
  border: 1px solid var(--apple-blue-tint-strong);
  border-radius: var(--radius-card);
}

.competitor-insight-headline small {
  display: block;
  color: var(--apple-blue-active);
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.competitor-insight-headline p {
  margin: 3px 0 0;
  color: var(--apple-label);
  font-size: 12.5px;
  font-weight: 600;
}

.competitor-insight-body {
  margin-top: 4px !important;
  color: var(--apple-label-secondary) !important;
  font-size: 11.5px !important;
  font-weight: 400 !important;
}

.competitor-insight-stats {
  display: grid;
  gap: 4px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.competitor-insight-stats li {
  align-items: center;
  display: grid;
  gap: 7px;
  grid-template-columns: auto 1fr auto;
  padding: 5px 8px;
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
}

.competitor-insight-stat-icon {
  align-items: center;
  border-radius: 999px;
  display: inline-flex;
  height: 20px;
  justify-content: center;
  width: 20px;
}

.competitor-insight-stats li.is-price .competitor-insight-stat-icon {
  background: var(--apple-red-tint);
  color: var(--apple-red-text);
}
.competitor-insight-stats li.is-activity .competitor-insight-stat-icon {
  background: var(--apple-teal);
  color: #ffffff;
}
.competitor-insight-stats li.is-core .competitor-insight-stat-icon {
  background: var(--apple-purple-tint);
  color: var(--apple-purple);
}
.competitor-insight-stats li.is-neutral .competitor-insight-stat-icon {
  background: var(--apple-canvas-sunken);
  color: var(--apple-label-tertiary);
}

.competitor-insight-stats li strong {
  color: var(--text-primary);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}

.competitor-insight-stats li small {
  display: block;
  /* WCAG: the 10.5px label needs 4.5:1; the muted token only reaches ~3.2:1
     on the sunken stat tile. */
  color: var(--apple-label-secondary);
  font-size: 10.5px;
}

.competitor-insight-stats li em {
  /* WCAG: the 10.5px delta needs 4.5:1; the quaternary token only reaches
     ~2.3:1 on the sunken stat tile. */
  color: var(--apple-label-secondary);
  font-size: 10.5px;
  font-style: normal;
  font-weight: 600;
}

.competitor-insight-top small {
  display: block;
  margin-bottom: 4px;
  /* WCAG: the 10.5px hint needs 4.5:1 on the white aside. */
  color: var(--apple-label-secondary);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  line-height: 1.4;
}

.competitor-insight-top ul {
  display: grid;
  gap: 3px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.competitor-insight-top li {
  align-items: center;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 28px;
  overflow: hidden;
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
}

.competitor-insight-top button {
  align-items: center;
  background: transparent;
  border: 0;
  color: inherit;
  cursor: pointer;
  font: inherit;
}

.competitor-insight-top-main {
  display: flex;
  gap: 8px;
  justify-content: space-between;
  min-width: 0;
  padding: 4px 8px;
  text-align: left;
  /*
   * 这是 <button>，会继承 base.css 的 white-space: nowrap。
   * 长品牌名（如「Popcan Julio (Author) Format: Paperback」）
   * 因此不换行、撑出侧栏并压到相邻内容上。这里复位换行。
   */
  white-space: normal;
  overflow: hidden;
}

/* 品牌名过长时省略，而不是把行撑破 */
.competitor-insight-top-main > span {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.competitor-insight-top-main strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.competitor-insight-top-main svg {
  flex: 0 0 auto;
}

.competitor-insight-top-main span {
  min-width: 0;
}

.competitor-insight-top button:hover {
  background: var(--apple-fill-tertiary);
}

.competitor-insight-top-external {
  align-self: stretch;
  border-left: 1px solid var(--border-color) !important;
  color: var(--text-muted) !important;
  display: inline-flex;
  justify-content: center;
  padding: 0;
}

.competitor-insight-top-external svg {
  flex: 0 0 auto;
}

.competitor-insight-top strong {
  color: var(--text-primary);
  font-size: 11.5px;
}

.competitor-insight-asin {
  display: block;
  /* WCAG: the 10.5px ASIN needs 4.5:1; the muted token only reaches ~3.2:1
     on the sunken row. */
  color: var(--apple-label-secondary);
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: 0.01em;
}

.competitor-insight-detail {
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 10px;
  min-height: var(--density-button-h);
  background: #ffffff;
  border: 1px solid var(--color-primary);
  border-radius: var(--radius-control);
  color: var(--color-primary);
  cursor: pointer;
  display: inline-flex;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
}

.competitor-insight-detail:hover {
  background: var(--color-primary);
  color: #ffffff;
}
</style>
