<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElButton, ElDialog, ElInput, ElOption, ElSelect } from "element-plus";
import type { Task } from "@amazon-monitor/shared";
import { taskEvidenceRows } from "../../utils/task-evidence.js";

const props = defineProps<{
  task: Task | null;
  saving: boolean;
}>();

const emit = defineEmits<{
  close: [];
  submit: [result: NonNullable<Task["reviewResult"]>, note: string | undefined];
}>();

const reviewResult = ref<NonNullable<Task["reviewResult"]>>("CONFIRMED");
const reviewNote = ref("");
const evidenceRows = computed(() => taskEvidenceRows(props.task));

const visible = computed({
  get: () => props.task !== null,
  set: (value: boolean) => {
    if (!value) emit("close");
  }
});

watch(() => props.task, () => {
  reviewResult.value = "CONFIRMED";
  reviewNote.value = "";
});

function submit(): void {
  emit("submit", reviewResult.value, reviewNote.value.trim() || undefined);
}
</script>

<template>
  <ElDialog v-model="visible" :title="task ? `复盘任务｜${task.title}` : '复盘任务'" width="640px" destroy-on-close>
    <div v-if="task" class="review-evidence">
      <strong>执行记录</strong>
      <p>{{ task.actionTaken }}</p>
      <small v-if="task.dueDate">跟进期限：{{ task.dueDate }}</small>
      <div v-if="evidenceRows.length" class="review-evidence__metrics">
        <strong>执行前后指标</strong>
        <table>
          <thead><tr><th>指标</th><th>执行前</th><th>执行后</th></tr></thead>
          <tbody><tr v-for="row in evidenceRows" :key="`${row.label}-${row.unit}`"><td>{{ row.label }}</td><td>{{ row.before ?? "未记录" }}{{ row.before !== null && row.unit ? ` ${row.unit}` : "" }}</td><td>{{ row.after ?? "未记录" }}{{ row.after !== null && row.unit ? ` ${row.unit}` : "" }}</td></tr></tbody>
        </table>
      </div>
      <small v-else>本次执行未记录可比较指标，复盘结论可标记为“数据不足”。</small>
    </div>
    <ElSelect v-model="reviewResult" placeholder="复盘结果" style="width: 100%">
      <ElOption label="判断成立" value="CONFIRMED" />
      <ElOption label="短期冲榜后回落" value="REVERTED" />
      <ElOption label="仍在持续" value="CONTINUING" />
      <ElOption label="机会消失" value="FAILED" />
      <ElOption label="数据不足" value="UNCLEAR" />
    </ElSelect>
    <ElInput v-model="reviewNote" type="textarea" :rows="3" placeholder="复盘备注（可选）" style="margin-top: 12px" />
    <template #footer>
      <ElButton :disabled="saving" @click="emit('close')">取消</ElButton>
      <ElButton type="primary" :loading="saving" @click="submit">提交复盘</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.review-evidence { border: 1px solid var(--apple-separator); border-radius: 6px; color: var(--apple-label-secondary); margin-bottom: 12px; padding: 10px 12px; }
.review-evidence strong { color: var(--apple-label); font-size: 12px; }
.review-evidence p { line-height: 1.55; margin: 6px 0; white-space: pre-wrap; }
.review-evidence small { color: var(--apple-label-secondary); display: block; }
.review-evidence__metrics { display: grid; gap: 6px; margin: 10px 0; }
.review-evidence__metrics table { border-collapse: collapse; font-size: 12px; width: 100%; }
.review-evidence__metrics th, .review-evidence__metrics td { border-bottom: 1px solid var(--apple-separator); padding: 6px 8px; text-align: left; }
.review-evidence__metrics th { background: var(--apple-canvas-sunken); color: var(--apple-label-secondary); }
</style>
