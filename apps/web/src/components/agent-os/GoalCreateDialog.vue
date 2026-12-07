<script setup lang="ts">
import { reactive, ref } from "vue";
import { storeToRefs } from "pinia";
import { ElButton, ElDialog, ElInput, ElInputNumber, ElMessage, ElOption, ElSelect } from "element-plus";
import { useAgentOsStore } from "../../stores/agentOs";

const open = defineModel<boolean>({ default: false });
const store = useAgentOsStore();
const { goalSaving, goalError } = storeToRefs(store);
const form = reactive({
  type: "business_growth",
  metric: "organic_rank",
  targetValue: 20,
  currentValue: null as number | null,
  priority: 1,
  deadline: ""
});
const formError = ref("");

async function submit(): Promise<void> {
  formError.value = "";
  if (!Number.isFinite(form.targetValue)) {
    formError.value = "请填写有效的目标值。";
    return;
  }
  try {
    await store.createGoal({
      type: form.type,
      metric: form.metric,
      targetValue: form.targetValue,
      currentValue: form.currentValue,
      priority: form.priority,
      deadline: form.deadline ? new Date(`${form.deadline}T00:00:00+08:00`).toISOString() : null
    });
    ElMessage.success("运营 Goal 已创建。");
    open.value = false;
  } catch { /* store retains the API error */ }
}
</script>

<template>
  <ElDialog v-model="open" title="创建运营 Goal" width="min(560px, calc(100vw - 32px))" destroy-on-close>
    <form class="goal-form" @submit.prevent="submit">
      <p>目标用于组织运营证据与行动复盘；创建 Goal 本身不会自动执行 Amazon 写操作。</p>
      <label><span>目标类型</span><ElSelect v-model="form.type"><ElOption label="业务增长" value="business_growth" /><ElOption label="排名改善" value="rank_improvement" /><ElOption label="运营效率" value="operations_efficiency" /></ElSelect></label>
      <label><span>跟踪指标</span><ElSelect v-model="form.metric"><ElOption label="自然排名（越小越好）" value="organic_rank" /><ElOption label="BSR 排名（越小越好）" value="bsr_rank" /><ElOption label="销售订单" value="orders" /><ElOption label="销售额" value="sales_amount" /><ElOption label="评分" value="rating" /></ElSelect></label>
      <label><span>目标值</span><ElInputNumber v-model="form.targetValue" :min="0.0001" :step="1" controls-position="right" /></label>
      <label><span>当前基线（可选）</span><ElInputNumber v-model="form.currentValue" :step="1" controls-position="right" /></label>
      <label><span>优先级</span><ElSelect v-model="form.priority"><ElOption label="P0" :value="0" /><ElOption label="P1" :value="1" /><ElOption label="P2" :value="2" /><ElOption label="P3" :value="3" /></ElSelect></label>
      <label><span>截止日期（可选）</span><ElInput v-model="form.deadline" type="date" /></label>
      <p v-if="formError || goalError" class="goal-form__error" role="alert">{{ formError || goalError }}</p>
      <div class="goal-form__actions"><ElButton @click="open = false">取消</ElButton><ElButton type="primary" native-type="submit" :loading="goalSaving">创建 Goal</ElButton></div>
    </form>
  </ElDialog>
</template>

<style scoped>
.goal-form { display: grid; gap: 12px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.goal-form > p:first-child { color: var(--apple-label-secondary); font-size: 12px; grid-column: 1 / -1; margin: 0; }
.goal-form label { display: grid; gap: 5px; }
.goal-form label > span { color: var(--apple-label-secondary); font-size: 12px; }
.goal-form :deep(.el-select), .goal-form :deep(.el-input-number) { width: 100%; }
.goal-form__error { color: var(--apple-red-text); font-size: 12px; grid-column: 1 / -1; margin: 0; }
.goal-form__actions { display: flex; gap: 8px; grid-column: 1 / -1; justify-content: flex-end; }
@media (max-width: 600px) { .goal-form { grid-template-columns: 1fr; } }
</style>
