<script setup lang="ts">
import { computed, type Component } from "vue";
import {
  ArrowDownRight,
  ArrowUpRight,
  Flame,
  KeyRound,
  Layers,
  Sparkles,
  TrendingDown,
} from "@lucide/vue";
import type { CompetitorKpi } from "../utils/competitor-pool";

interface Props {
  kpis: CompetitorKpi[];
}

const props = defineProps<Props>();

function deltaText(delta: number | null): string {
  if (delta === null) return "较昨日 -";
  if (delta > 0) return `较昨日 ▲ ${delta}`;
  if (delta < 0) return `较昨日 ▼ ${Math.abs(delta)}`;
  return "较昨日 持平";
}

function deltaTone(delta: number | null): "up" | "down" | "flat" | "none" {
  if (delta === null) return "none";
  if (delta > 0) return "up";
  if (delta < 0) return "down";
  return "flat";
}

const ICON_MAP: Record<CompetitorKpi["tone"], Component> = {
  total: Layers,
  core: Flame,
  new: Sparkles,
  price: TrendingDown,
  key: KeyRound,
};

const TREND_HINT: Record<
  CompetitorKpi["tone"],
  { upIsGood: boolean; label: string }
> = {
  total: { upIsGood: true, label: "总竞品数 / 全部入池 ASIN" },
  core: { upIsGood: false, label: "核心分层 / 手动核心标记" },
  new: { upIsGood: false, label: "近 7 天新进" },
  price: { upIsGood: true, label: "Coupon/Deal 活动中" },
  key: { upIsGood: false, label: "高优跟进" },
};

function trendPath(item: CompetitorKpi): string | null {
  if (item.delta === null) return null;
  const previous = item.value - item.delta;
  if (previous === item.value) return "M0 20 L80 20";
  const previousY = previous < item.value ? 32 : 8;
  const currentY = previous < item.value ? 8 : 32;
  return `M0 ${previousY} L80 ${currentY}`;
}

const items = computed(() => props.kpis);
</script>

<template>
  <section class="ap-kpi-strip competitor-kpi-cards">
    <article
      v-for="item in items"
      :key="item.key"
      :class="['ap-kpi-strip__item', 'kpi-card', `kpi-card--${item.tone}`]"
    >
      <span class="ap-kpi-strip__label kpi-card-label">
        <span class="kpi-card-icon">
          <component :is="ICON_MAP[item.tone]" :size="13" />
        </span>
        {{ item.label }}
      </span>
      <div class="kpi-card-figure">
        <strong class="ap-kpi-strip__value kpi-card-value">{{ item.value }}</strong>
        <svg
          v-if="trendPath(item)"
          class="kpi-card-spark"
          viewBox="0 0 80 40"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path :d="trendPath(item) ?? ''" />
        </svg>
      </div>
      <div class="kpi-card-foot">
        <small :class="['kpi-card-delta', `is-${deltaTone(item.delta)}`]">
          <ArrowUpRight v-if="deltaTone(item.delta) === 'up'" :size="11" />
          <ArrowDownRight
            v-else-if="deltaTone(item.delta) === 'down'"
            :size="11"
          />
          {{ deltaText(item.delta) }}
        </small>
        <small class="ap-kpi-strip__note kpi-card-note">{{ TREND_HINT[item.tone].label }}</small>
      </div>
    </article>
  </section>
</template>

<style scoped>
.competitor-kpi-cards {
  min-width: 0;
}

.kpi-card {
  align-items: stretch;
  background: transparent;
  border: 0;
  border-right: 1px solid var(--apple-separator);
  border-radius: 0;
  display: grid;
  gap: 1px;
  padding: 7px 12px;
}

.kpi-card:last-child {
  border-right: 0;
}

.kpi-card-icon {
  align-items: center;
  background: var(--apple-blue-tint);
  border-radius: 999px;
  color: var(--apple-blue);
  display: inline-flex;
  height: 18px;
  justify-content: center;
  width: 18px;
}

.kpi-card--total .kpi-card-icon {
  background: var(--apple-blue-tint);
  color: var(--apple-blue);
}
.kpi-card--core .kpi-card-icon {
  background: var(--apple-red-tint);
  color: var(--apple-red-text);
}
.kpi-card--new .kpi-card-icon {
  background: var(--apple-green-tint);
  color: var(--apple-green-text);
}
.kpi-card--price .kpi-card-icon {
  background: var(--apple-teal);
  color: #ffffff;
}
.kpi-card--key .kpi-card-icon {
  background: var(--apple-purple-tint);
  color: var(--apple-purple);
}

.kpi-card-value {
  color: var(--text-primary);
  font-size: 22px;
  font-weight: 650;
  line-height: 1.15;
}

.kpi-card-figure {
  align-items: flex-end;
  display: flex;
  gap: 8px;
  min-width: 0;
}

.kpi-card-foot {
  align-items: center;
  display: flex;
  gap: 8px;
  min-width: 0;
}

.kpi-card-delta {
  align-items: center;
  display: inline-flex;
  flex: 0 0 auto;
  font-size: 10.5px;
  font-weight: 600;
  gap: 1px;
}

.kpi-card-delta.is-up {
  color: var(--apple-green-text);
}
.kpi-card-delta.is-down {
  color: var(--apple-red-text);
}
.kpi-card-delta.is-flat {
  color: var(--text-muted);
}
.kpi-card-delta.is-none {
  /* WCAG: the 10.5px delta needs 4.5:1; the quaternary token only reaches
     ~2.3:1 on the sunken strip. */
  color: var(--apple-label-secondary);
}

.kpi-card-note {
  overflow: hidden;
  /* WCAG: the 10.5px note needs 4.5:1; the muted (tertiary) token only
     reaches ~3.2:1 on the sunken strip. */
  color: var(--apple-label-secondary);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kpi-card-spark {
  fill: none;
  flex: 0 0 auto;
  height: 16px;
  pointer-events: none;
  stroke: currentColor;
  stroke-width: 1.4;
  width: 40px;
}

.kpi-card--total .kpi-card-spark {
  color: var(--apple-blue);
}
.kpi-card--core .kpi-card-spark {
  color: var(--apple-red-text);
}
.kpi-card--new .kpi-card-spark {
  color: var(--apple-green-text);
}
.kpi-card--price .kpi-card-spark {
  color: var(--apple-teal);
}
.kpi-card--key .kpi-card-spark {
  color: var(--apple-purple);
}
</style>
