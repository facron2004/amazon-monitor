<script setup lang="ts">
type ActionColumnKey = "todo" | "mid" | "closed";

defineProps<{
  todoCount: number;
  midCount: number;
  closedCount: number;
  reviewDueCount: number;
  reviewDueDetail: string;
  unassignedCount: number;
  displayDate: string;
  reviewDueActive: boolean;
  unassignedActive: boolean;
}>();

const emit = defineEmits<{
  (event: "select-column", column: ActionColumnKey): void;
  (event: "focus-review-due"): void;
  (event: "focus-unassigned"): void;
}>();
</script>

<template>
  <!--
    KPI 条的第一段。根节点 display: contents，
    每个条目直接渲染成 .ap-kpi-strip__item，
    由 ActionCenterPanel 的 .ap-kpi-strip 统一承载。
  -->
  <header class="action-status-kpis">
    <button
      type="button"
      class="ap-kpi-strip__item status-kpi"
      @click="emit('select-column', 'todo')"
    >
      <span class="ap-kpi-strip__label">待处理</span>
      <span class="ap-kpi-strip__value">{{ todoCount }}</span>
    </button>
    <button
      type="button"
      class="ap-kpi-strip__item status-kpi"
      @click="emit('select-column', 'mid')"
    >
      <span class="ap-kpi-strip__label">观察 / 待复盘</span>
      <span class="ap-kpi-strip__value">{{ midCount }}</span>
    </button>
    <button
      type="button"
      class="ap-kpi-strip__item status-kpi"
      @click="emit('select-column', 'closed')"
    >
      <span class="ap-kpi-strip__label">已跟进 / 已复盘</span>
      <span class="ap-kpi-strip__value">{{ closedCount }}</span>
    </button>
    <button
      type="button"
      class="ap-kpi-strip__item status-kpi"
      :class="{ 'is-active': reviewDueActive }"
      :aria-pressed="reviewDueActive"
      @click="emit('focus-review-due')"
    >
      <span class="ap-kpi-strip__label">到期复盘</span>
      <span class="status-kpi__row">
        <span class="ap-kpi-strip__value">{{ reviewDueCount }}</span>
        <span class="ap-kpi-strip__note">{{ reviewDueDetail }}</span>
      </span>
    </button>
    <button
      type="button"
      class="ap-kpi-strip__item status-kpi"
      :class="{ 'is-active': unassignedActive }"
      :aria-pressed="unassignedActive"
      @click="emit('focus-unassigned')"
    >
      <span class="ap-kpi-strip__label">未分配</span>
      <span class="ap-kpi-strip__value">{{ unassignedCount }}</span>
    </button>
    <span class="ap-kpi-strip__item status-kpi status-kpi--date">
      <span class="ap-kpi-strip__label">日期</span>
      <span class="ap-kpi-strip__value status-kpi__value-text">{{ displayDate }}</span>
    </span>
  </header>
</template>

<style scoped>
.action-status-kpis {
  display: contents;
}

.status-kpi {
  background: transparent;
  border: 0;
  border-right: 1px solid var(--apple-separator);
  box-shadow: none;
  cursor: pointer;
  font: inherit;
  text-align: left;
}

.status-kpi:hover {
  background: var(--apple-fill-tertiary);
}

.status-kpi.is-active {
  background: var(--apple-blue-tint);
}

.status-kpi.is-active .ap-kpi-strip__value {
  color: var(--apple-blue);
}

.status-kpi__row {
  align-items: baseline;
  display: flex;
  gap: 6px;
  min-width: 0;
}

.status-kpi__value-text {
  font-size: var(--text-md);
  font-weight: 600;
}

.status-kpi--date {
  border-right: 0;
  cursor: default;
  order: 99;
}

.status-kpi--date:hover {
  background: transparent;
}
</style>
