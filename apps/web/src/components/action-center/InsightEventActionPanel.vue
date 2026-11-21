<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { CalendarClock, CheckCircle2, ClipboardList, Eye, Save, UserRound } from "@lucide/vue";
import { ElButton, ElButtonGroup, ElDatePicker, ElInput, ElOption, ElSelect } from "element-plus";
import {
  asinWatchLevelLabels,
  insightReviewResultLabels,
  type AsinWatchLevel,
  type AsinWatchState,
  type InsightEvent,
  type InsightEventStatus,
  type InsightReviewResult
} from "@amazon-monitor/shared";
import { buildReviewPresetOptions } from "../../utils/actionCenterReviewPresets";
import { useWriteAccess } from "../../composables/useWriteAccess";

const { canWrite } = useWriteAccess();

const props = defineProps<{
  event: InsightEvent;
  currentDate: string;
  watchState: AsinWatchState | null;
}>();

const emit = defineEmits<{
  (event: "status", id: string, status: InsightEventStatus, reviewDueDate?: string | null): void;
  (event: "note", id: string, note: string): void;
  (event: "assignee", id: string, assignee: string | null): void;
  (event: "watch", id: string): void;
  (event: "watch-state", insight: InsightEvent, level: AsinWatchLevel): void;
  (event: "review", id: string, result: InsightReviewResult, note?: string | null): void;
  (event: "convert-to-task", insight: InsightEvent): void;
}>();

const noteDraft = ref("");
const assigneeDraft = ref("");
const reviewResult = ref<InsightReviewResult>("CONFIRMED");
const reviewDateDraft = ref("");
const watchLevelDraft = ref<AsinWatchLevel>("NORMAL");

const reviewResultValues: InsightReviewResult[] = [
  "CONFIRMED",
  "REVERTED",
  "CONTINUING",
  "FAILED",
  "UNCLEAR"
];
const reviewOptions: Array<{ value: InsightReviewResult; label: string }> = reviewResultValues.map((value) => ({
  value,
  label: insightReviewResultLabels[value]
}));
const watchOptions = (Object.entries(asinWatchLevelLabels) as Array<[AsinWatchLevel, string]>).map(([value, label]) => ({ value, label }));
const reviewPresetOptions = computed(() => buildReviewPresetOptions(props.currentDate || props.event.eventDate, props.event));

watch(
  () => [props.event.id, props.watchState?.watchLevel] as const,
  () => {
    noteDraft.value = props.event.userNote ?? "";
    assigneeDraft.value = props.event.assignee ?? "";
    reviewResult.value = props.event.reviewResult ?? "CONFIRMED";
    reviewDateDraft.value = props.event.reviewDueDate ?? "";
    watchLevelDraft.value = props.watchState?.watchLevel ?? "NORMAL";
  },
  { immediate: true }
);

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function reviewResultValue(value: unknown): InsightReviewResult {
  return reviewOptions.some((option) => option.value === value) ? value as InsightReviewResult : "CONFIRMED";
}

function watchLevelValue(value: unknown): AsinWatchLevel {
  return watchOptions.some((option) => option.value === value) ? value as AsinWatchLevel : "NORMAL";
}

function saveAssignee(): void {
  if (!canWrite.value) return;
  const assignee = assigneeDraft.value.trim();
  emit("assignee", props.event.id, assignee || null);
}

function saveNote(): void {
  if (!canWrite.value) return;
  emit("note", props.event.id, noteDraft.value);
}

function scheduleReview(): void {
  if (!canWrite.value) return;
  if (!reviewDateDraft.value) return;
  emit("status", props.event.id, "REVIEW_PENDING", reviewDateDraft.value);
}

function schedulePresetReview(date: string): void {
  if (!canWrite.value) return;
  reviewDateDraft.value = date;
  emit("status", props.event.id, "REVIEW_PENDING", date);
}

function updateWatchLevel(value: unknown): void {
  if (!canWrite.value) return;
  watchLevelDraft.value = watchLevelValue(value);
  emit("watch-state", props.event, watchLevelDraft.value);
}
</script>

<template>
  <section class="action-panel">
    <div class="action-panel-head">
      <div>
        <span>行动闭环</span>
        <h3>跟进与复盘</h3>
      </div>
      <ElButton size="small" plain :disabled="!canWrite" @click="emit('watch', event.id)">
        <Eye :size="14" />
        <span>观察</span>
      </ElButton>
      <ElButton
        v-if="event.status !== 'CONVERTED_TO_TASK'"
        size="small"
        type="primary"
        plain
        :disabled="!canWrite"
        @click="emit('convert-to-task', event)"
      >
        <ClipboardList :size="14" />
        <span>转化为任务</span>
      </ElButton>
    </div>

    <div class="action-grid">
      <label>
        <span>负责人</span>
        <ElInput
          :model-value="assigneeDraft"
          placeholder="负责人"
          maxlength="120"
          clearable
          :disabled="!canWrite"
          @update:model-value="assigneeDraft = stringValue($event)"
          @keyup.enter="saveAssignee"
        >
          <template #prefix>
            <UserRound :size="14" />
          </template>
          <template #append>
            <ElButton :disabled="!canWrite" @click="saveAssignee">保存</ElButton>
          </template>
        </ElInput>
      </label>

      <label v-if="event.asin">
        <span>竞品等级</span>
        <ElSelect :model-value="watchLevelDraft" :disabled="!canWrite" @update:model-value="updateWatchLevel">
          <ElOption v-for="option in watchOptions" :key="option.value" :label="option.label" :value="option.value" />
        </ElSelect>
      </label>
    </div>

    <div class="status-actions">
      <ElButtonGroup>
        <ElButton :disabled="!canWrite" @click="emit('status', event.id, 'FOLLOWED')">
          <CheckCircle2 :size="14" />
          <span>已跟进</span>
        </ElButton>
        <ElButton :disabled="!canWrite" @click="emit('status', event.id, 'IGNORED')">忽略</ElButton>
      </ElButtonGroup>
    </div>

    <label class="review-schedule-row">
      <span>下次复盘</span>
      <div>
        <ElDatePicker
          :model-value="reviewDateDraft"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="选择复盘日期"
          :disabled="!canWrite"
          @update:model-value="reviewDateDraft = stringValue($event)"
        />
        <ElButton type="primary" :disabled="!reviewDateDraft || !canWrite" @click="scheduleReview">
          <CalendarClock :size="14" />
          <span>设置复盘</span>
        </ElButton>
      </div>
    </label>

    <div v-if="reviewPresetOptions.length" class="review-preset-row">
      <ElButton
        v-for="option in reviewPresetOptions"
        :key="option.key"
        size="small"
        plain
        :disabled="!canWrite"
        @click="schedulePresetReview(option.date)"
      >
        <CalendarClock :size="14" />
        <span>{{ option.label }} · {{ option.date.slice(5) }}</span>
      </ElButton>
    </div>

    <label>
      <span>备注</span>
      <ElInput
        :model-value="noteDraft"
        type="textarea"
        :rows="4"
        :disabled="!canWrite"
        placeholder="记录判断依据、下一步动作或复盘观察"
        @update:model-value="noteDraft = stringValue($event)"
      />
    </label>
    <ElButton class="save-note-button" plain :disabled="!canWrite" @click="saveNote">
      <Save :size="14" />
      <span>保存备注</span>
    </ElButton>

    <div class="review-result-row">
      <ElSelect :model-value="reviewResult" :disabled="!canWrite" @update:model-value="reviewResult = reviewResultValue($event)">
        <ElOption v-for="option in reviewOptions" :key="option.value" :label="option.label" :value="option.value" />
      </ElSelect>
      <ElButton type="primary" :disabled="!canWrite" @click="emit('review', event.id, reviewResult, noteDraft)">标记复盘</ElButton>
    </div>
  </section>
</template>

<style scoped>
.action-panel {
  border-top: 1px solid var(--apple-separator);
  display: grid;
  gap: 12px;
  margin-top: 18px;
  padding-top: 16px;
}

.action-panel-head {
  align-items: center;
  display: flex;
  gap: 12px;
  justify-content: space-between;
}

.action-panel-head span,
label > span {
  color: var(--apple-label-secondary);
  display: block;
  font-size: 12px;
  font-weight: 600;
}

.action-panel-head h3 {
  color: var(--apple-label);
  font-size: 15px;
  margin: 3px 0 0;
}

.action-grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

label {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.status-actions,
.save-note-button {
  justify-self: start;
}

.review-schedule-row > div,
.review-result-row {
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0, 1fr) auto;
}

.review-preset-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.action-panel :deep(.el-input__wrapper),
.action-panel :deep(.el-select__wrapper),
.action-panel :deep(.el-textarea__inner) {
  border-radius: 8px;
}

.action-panel :deep(.el-button span) {
  align-items: center;
  display: inline-flex;
  gap: 6px;
}

.action-panel :deep(.el-date-editor.el-input) {
  width: 100%;
}

@media (max-width: 560px) {
  .action-grid,
  .review-schedule-row > div,
  .review-result-row {
    grid-template-columns: 1fr;
  }

  .status-actions,
  .save-note-button {
    justify-self: stretch;
  }
}
</style>
