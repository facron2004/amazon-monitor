<script setup lang="ts">
import { computed } from "vue";

interface ActionKpiCardsProps {
  p0Count: number;
  p1Count: number;
  todoCount: number;
  watchingCount: number;
  reviewDueCount: number;
  confirmedCount: number;
  coreRiskCount: number;
}

type KpiKey = keyof ActionKpiCardsProps;
type KpiTone = "risk" | "attention" | "good" | "neutral";

const props = defineProps<ActionKpiCardsProps>();

// todoCount 与 ActionCenterKpiBar 的「待处理」是同一口径的重复指标，
// 已合并进同一条 KPI 条，因此这里不再单独渲染。
const cards = computed<Array<{
  key: KpiKey;
  label: string;
  description: string;
  tone: KpiTone;
}>>(() => [
  {
    key: "p0Count",
    label: "今日 P0",
    description: "今日 P0 事件数",
    tone: props.p0Count > 0 ? "risk" : "neutral"
  },
  {
    key: "p1Count",
    label: "今日 P1",
    description: "今日 P1 事件数",
    tone: props.p1Count > 0 ? "attention" : "neutral"
  },
  {
    key: "watchingCount",
    label: "观察中 ASIN",
    description: "观察中 ASIN 数",
    tone: "neutral"
  },
  {
    key: "reviewDueCount",
    label: "待复盘 ASIN",
    description: "待复盘 ASIN 数",
    tone: props.reviewDueCount > 0 ? "attention" : "neutral"
  },
  {
    key: "confirmedCount",
    label: "已验证机会",
    description: "已验证有效机会数",
    tone: "good"
  },
  {
    key: "coreRiskCount",
    label: "高风险核心",
    description: "高风险核心竞品数",
    tone: props.coreRiskCount > 0 ? "risk" : "neutral"
  }
]);

function valueOf(key: KpiKey): number {
  return props[key];
}

function toneClass(tone: KpiTone): string {
  return tone === "neutral" ? "" : `ap-kpi-strip__item--${tone}`;
}
</script>

<template>
  <!--
    KPI 条的第二段。根节点 display: contents，
    与 ActionCenterKpiBar 共用同一条 .ap-kpi-strip。
  -->
  <div class="action-kpi-grid">
    <article
      v-for="card in cards"
      :key="card.key"
      class="ap-kpi-strip__item action-kpi"
      :class="toneClass(card.tone)"
      :title="card.description"
    >
      <span class="ap-kpi-strip__label">{{ card.label }}</span>
      <span class="ap-kpi-strip__value">{{ valueOf(card.key) }}</span>
    </article>
  </div>
</template>

<style scoped>
.action-kpi-grid {
  display: contents;
}

.action-kpi {
  background: transparent;
}
</style>
