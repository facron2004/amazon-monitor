<script setup lang="ts">
import { computed, type Component } from "vue";
import {
  ArrowDownRight,
  ArrowUpRight,
  BadgePercent,
  Sparkles,
} from "@lucide/vue";
import type { CategoryDailyKpiDelta } from "@amazon-monitor/shared";

interface Props {
  moversCount: number;
  promotionsCount: number;
  fadingCount: number;
  reviewGrowthCount: number;
  yesterdayDelta: CategoryDailyKpiDelta;
}

interface KpiItem {
  key: keyof CategoryDailyKpiDelta;
  label: string;
  value: number;
  delta: number | null;
  tone: "new" | "rise" | "fall" | "activity" | "price" | "brand";
  icon: Component;
  note: string;
}

const props = defineProps<Props>();

function deltaText(delta: number | null): string {
  if (delta === null) return "较昨日 -";
  if (delta > 0) return `较昨日 +${delta}`;
  if (delta < 0) return `较昨日 ${delta}`;
  return "较昨日 持平";
}

function deltaTone(delta: number | null): "up" | "down" | "flat" | "none" {
  if (delta === null) return "none";
  if (delta > 0) return "up";
  if (delta < 0) return "down";
  return "flat";
}

const items = computed<KpiItem[]>(() => [
  {
    key: "movers",
    label: "异动",
    value: props.moversCount,
    delta: props.yesterdayDelta.movers,
    tone: "new",
    icon: Sparkles,
    note: "新进 + 上升 + 品牌矩阵",
  },
  {
    key: "promotions",
    label: "活动",
    value: props.promotionsCount,
    delta: props.yesterdayDelta.promotions,
    tone: "activity",
    icon: BadgePercent,
    note: "Coupon 启动 + Deal 启动",
  },
  {
    key: "fading",
    label: "风险",
    value: props.fadingCount,
    delta: props.yesterdayDelta.fading,
    tone: "fall",
    icon: ArrowDownRight,
    note: "Coupon/Deal 结束 + Rank 下滑",
  },
  {
    key: "reviewGrowth",
    label: "Review 增长",
    value: props.reviewGrowthCount,
    delta: props.yesterdayDelta.reviewGrowth,
    tone: "rise",
    icon: ArrowUpRight,
    note: "Review 净增量事件",
  },
]);
</script>

<template>
  <section class="ap-kpi-strip category-kpi-strip">
    <article
      v-for="item in items"
      :key="item.key"
      :class="['ap-kpi-strip__item', 'kpi-card', `kpi-card--${item.tone}`]"
    >
      <span class="ap-kpi-strip__label kpi-card-label">
        <span class="kpi-card-icon">
          <component :is="item.icon" :size="13" />
        </span>
        {{ item.label }}
      </span>
      <div class="kpi-card-figure">
        <strong class="ap-kpi-strip__value kpi-card-value">{{ item.value }}</strong>
        <small :class="['kpi-card-delta', `is-${deltaTone(item.delta)}`]">{{
          deltaText(item.delta)
        }}</small>
      </div>
      <small class="ap-kpi-strip__note kpi-card-note">{{ item.note }}</small>
    </article>
  </section>
</template>

<style scoped>
.category-kpi-strip {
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

.kpi-card--new .kpi-card-icon {
  background: var(--apple-blue-tint);
  color: var(--apple-blue);
}
.kpi-card--rise .kpi-card-icon {
  background: var(--apple-green-tint);
  color: var(--apple-green-text);
}
.kpi-card--fall .kpi-card-icon {
  background: var(--apple-red-tint);
  color: var(--apple-red-text);
}
.kpi-card--activity .kpi-card-icon {
  background: var(--apple-orange-tint);
  color: var(--apple-orange-text);
}
.kpi-card--price .kpi-card-icon {
  background: var(--apple-orange-tint);
  color: var(--apple-orange-text);
}
.kpi-card--brand .kpi-card-icon {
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
  align-items: baseline;
  display: flex;
  gap: 8px;
  min-width: 0;
}

.kpi-card-delta {
  font-size: 10.5px;
  font-weight: 600;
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
  color: var(--apple-label-secondary);
}

.kpi-card-note {
  overflow: hidden;
  color: var(--apple-label-secondary);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
