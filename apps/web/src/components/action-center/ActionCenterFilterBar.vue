<script setup lang="ts">
import { Filter, SlidersHorizontal } from "@lucide/vue";
import { ElButton, ElCheckbox, ElInput, ElOption, ElPopover, ElSelect } from "element-plus";
import {
  insightEventLevels,
  insightEventStatuses,
  insightEventStatusLabels,
  insightEventTypes,
  insightEventTypeLabels,
  insightReviewResultLabels,
  insightReviewResults,
  attributionTagLabels,
  attributionTags,
  strategyTagLabels,
  strategyTags
} from "@amazon-monitor/shared";
import type { InsightEventFilters } from "../../stores/insightEvents";
import { actionEvidenceMovementFilterOptions } from "../../utils/actionCenterEvidenceDeltas";
import { reviewCadenceBucketOptions } from "../../utils/actionCenterReviewCadence";
import { actionScoreDriverOptions } from "../../utils/actionCenterScoreBreakdown";
import { actionSignalFlowStageOptions } from "../../utils/actionCenterSignalFlow";

const props = defineProps<{
  filters: InsightEventFilters;
  loading: boolean;
}>();

const sortOptions: Array<{ value: InsightEventFilters["sortBy"]; label: string }> = [
  { value: "score", label: "机会分" },
  { value: "level", label: "事件等级" },
  { value: "rankChange", label: "排名变化" },
  { value: "reviewChange", label: "Review 增量" },
  { value: "createdAt", label: "创建时间" }
];

const emit = defineEmits<{
  (event: "update:filters", value: InsightEventFilters): void;
  (event: "apply"): void;
}>();

function updateFilter<K extends keyof InsightEventFilters>(key: K, value: InsightEventFilters[K]): void {
  emit("update:filters", { ...props.filters, [key]: value });
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function checkedValue(value: unknown): boolean {
  return value === true;
}
</script>

<template>
  <!--
    与 ActionCenterHeader 合并进同一条 .ap-toolbar：
    根节点 display: contents，常用筛选留在工具行，
    其余筛选项收进「更多筛选」浮层，props / emits 保持不变。
  -->
  <div class="action-filter-bar">
    <div class="filter-control-grid">
      <ElSelect
        :model-value="filters.level"
        aria-label="事件等级筛选"
        placeholder="全部等级"
        clearable
        @update:model-value="updateFilter('level', stringValue($event) as InsightEventFilters['level'])"
      >
        <ElOption v-for="level in insightEventLevels" :key="level" :label="level" :value="level" />
      </ElSelect>
      <ElSelect
        :model-value="filters.status"
        aria-label="事件状态筛选"
        placeholder="全部状态"
        clearable
        @update:model-value="updateFilter('status', stringValue($event) as InsightEventFilters['status'])"
      >
        <ElOption v-for="status in insightEventStatuses" :key="status" :label="insightEventStatusLabels[status]" :value="status" />
      </ElSelect>
      <ElSelect
        :model-value="filters.eventType"
        aria-label="事件类型筛选"
        placeholder="全部类型"
        clearable
        @update:model-value="updateFilter('eventType', stringValue($event) as InsightEventFilters['eventType'])"
      >
        <ElOption v-for="type in insightEventTypes" :key="type" :label="insightEventTypeLabels[type]" :value="type" />
      </ElSelect>
      <ElSelect
        :model-value="filters.sortBy"
        aria-label="事件排序方式"
        placeholder="排序"
        @update:model-value="updateFilter('sortBy', stringValue($event) as InsightEventFilters['sortBy'])"
      >
        <ElOption v-for="option in sortOptions" :key="option.value" :label="option.label" :value="option.value" />
      </ElSelect>

      <ElInput
        class="filter-asin"
        :model-value="filters.asin"
        placeholder="ASIN"
        clearable
        @update:model-value="updateFilter('asin', stringValue($event))"
        @keyup.enter="emit('apply')"
      />

      <ElPopover placement="bottom-start" :width="640" trigger="click">
        <template #reference>
          <ElButton class="filter-more" text>
            <SlidersHorizontal :size="14" />
            <span>更多筛选</span>
          </ElButton>
        </template>

        <div class="filter-advanced">
          <ElSelect
            :model-value="filters.reviewResult"
            aria-label="复盘结果筛选"
            placeholder="复盘结果"
            clearable
            @update:model-value="updateFilter('reviewResult', stringValue($event) as InsightEventFilters['reviewResult'])"
          >
            <ElOption v-for="result in insightReviewResults" :key="result" :label="insightReviewResultLabels[result]" :value="result" />
          </ElSelect>
          <ElSelect
            :model-value="filters.strategyTag"
            aria-label="策略标签筛选"
            placeholder="策略标签"
            clearable
            @update:model-value="updateFilter('strategyTag', stringValue($event) as InsightEventFilters['strategyTag'])"
          >
            <ElOption v-for="tag in strategyTags" :key="tag" :label="strategyTagLabels[tag]" :value="tag" />
          </ElSelect>
          <ElSelect
            :model-value="filters.attributionTag"
            aria-label="归因驱动筛选"
            placeholder="归因驱动"
            clearable
            @update:model-value="updateFilter('attributionTag', stringValue($event) as InsightEventFilters['attributionTag'])"
          >
            <ElOption v-for="tag in attributionTags" :key="tag" :label="attributionTagLabels[tag]" :value="tag" />
          </ElSelect>
          <ElSelect
            :model-value="filters.evidenceMovement"
            aria-label="证据变化筛选"
            placeholder="证据变化"
            clearable
            @update:model-value="updateFilter('evidenceMovement', stringValue($event) as InsightEventFilters['evidenceMovement'])"
          >
            <ElOption v-for="option in actionEvidenceMovementFilterOptions" :key="option.value" :label="option.label" :value="option.value" />
          </ElSelect>
          <ElSelect
            :model-value="filters.reviewCadence"
            aria-label="复盘窗口筛选"
            placeholder="复盘窗口"
            clearable
            @update:model-value="updateFilter('reviewCadence', stringValue($event) as InsightEventFilters['reviewCadence'])"
          >
            <ElOption v-for="option in reviewCadenceBucketOptions" :key="option.value" :label="option.label" :value="option.value" />
          </ElSelect>
          <ElSelect
            :model-value="filters.actionStage"
            aria-label="行动阶段筛选"
            placeholder="行动阶段"
            clearable
            @update:model-value="updateFilter('actionStage', stringValue($event) as InsightEventFilters['actionStage'])"
          >
            <ElOption v-for="option in actionSignalFlowStageOptions" :key="option.value" :label="option.label" :value="option.value" />
          </ElSelect>
          <ElSelect
            :model-value="filters.scoreDriver"
            aria-label="评分驱动筛选"
            placeholder="评分驱动"
            clearable
            @update:model-value="updateFilter('scoreDriver', stringValue($event) as InsightEventFilters['scoreDriver'])"
          >
            <ElOption v-for="option in actionScoreDriverOptions" :key="option.value" :label="option.label" :value="option.value" />
          </ElSelect>
          <ElInput
            :model-value="filters.brand"
            placeholder="品牌"
            clearable
            @update:model-value="updateFilter('brand', stringValue($event))"
            @keyup.enter="emit('apply')"
          />
          <ElInput
            :model-value="filters.assignee"
            placeholder="负责人"
            clearable
            :disabled="filters.unassignedOnly"
            @update:model-value="updateFilter('assignee', stringValue($event))"
            @keyup.enter="emit('apply')"
          />

          <div class="filter-toggle-row">
            <ElCheckbox :model-value="filters.unassignedOnly" @update:model-value="updateFilter('unassignedOnly', checkedValue($event))">
              未分配
            </ElCheckbox>
            <ElCheckbox :model-value="filters.coreOnly" @update:model-value="updateFilter('coreOnly', checkedValue($event))">
              核心竞品
            </ElCheckbox>
            <ElCheckbox :model-value="filters.newBreakoutOnly" @update:model-value="updateFilter('newBreakoutOnly', checkedValue($event))">
              新品黑马
            </ElCheckbox>
            <ElCheckbox :model-value="filters.reviewDueOnly" @update:model-value="updateFilter('reviewDueOnly', checkedValue($event))">
              待复盘
            </ElCheckbox>
          </div>
        </div>
      </ElPopover>
    </div>

    <ElButton class="filter-apply" type="primary" :loading="loading" @click="emit('apply')">
      <Filter :size="14" />
      <span>筛选</span>
    </ElButton>
  </div>
</template>

<style scoped>
.action-filter-bar {
  display: contents;
}

.filter-control-grid {
  align-items: center;
  display: flex;
  flex: 1 1 auto;
  gap: 6px;
  min-width: 0;
  order: 3;
  overflow-x: auto;
  scrollbar-width: none;
}

.filter-control-grid::-webkit-scrollbar {
  display: none;
}

.filter-control-grid :deep(.el-select) {
  flex: 0 0 auto;
  width: 112px;
}

.filter-control-grid :deep(.el-input) {
  flex: 0 0 auto;
  width: 132px;
}

.filter-control-grid :deep(.filter-asin) {
  width: 124px;
}

.filter-control-grid :deep(.el-input__wrapper),
.filter-control-grid :deep(.el-select__wrapper) {
  min-height: var(--density-control-h);
}

.filter-more {
  flex: 0 0 auto;
}

.filter-apply {
  flex: 0 0 auto;
  order: 4;
}

/* 工具行顺序：标题(1) → 元信息(2) → 筛选控件(3) → 筛选按钮(4) → 动作(5) */

.filter-apply span {
  align-items: center;
  display: inline-flex;
  gap: 5px;
}

.filter-advanced {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.filter-advanced :deep(.el-select),
.filter-advanced :deep(.el-input) {
  width: 100%;
}

.filter-toggle-row {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  grid-column: 1 / -1;
}

.filter-toggle-row :deep(.el-checkbox) {
  height: var(--density-control-h);
  margin-right: 0;
  white-space: nowrap;
}
</style>
