<script setup lang="ts">
import { CheckCircle2, RefreshCw } from "@lucide/vue";
import { useWriteAccess } from "../../composables/useWriteAccess";

const { canWrite } = useWriteAccess();

defineProps<{
  date: string;
  generating: boolean;
  reviewing: boolean;
  reviewDueCount: number;
}>();

const emit = defineEmits<{
  (event: "generate"): void;
  (event: "evaluate-review-due"): void;
}>();
</script>

<template>
  <div class="action-center-head">
    <div>
      <span>Action Center</span>
      <h2>运营行动中心</h2>
      <p>{{ date }} · 洞察事件、归因评分、状态流转和复盘队列</p>
    </div>
    <div class="action-center-actions">
      <button class="secondary" type="button" :disabled="reviewing || reviewDueCount === 0 || !canWrite" @click="emit('evaluate-review-due')">
        <CheckCircle2 :size="16" :class="{ spinning: reviewing }" />
        <span>{{ reviewing ? "复盘中" : "自动复盘" }}</span>
      </button>
      <button class="primary" type="button" :disabled="generating || !canWrite" @click="emit('generate')">
        <RefreshCw :size="16" :class="{ spinning: generating }" />
        <span>{{ generating ? "生成中" : "生成洞察" }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.action-center-head {
  align-items: center;
  display: flex;
  gap: 16px;
  justify-content: space-between;
}

.action-center-head > div:first-child span {
  color: var(--text-secondary);
  display: block;
  font-size: 12px;
}

.action-center-head h2 {
  color: var(--text-primary);
  font-size: 26px;
  font-weight: 680;
  letter-spacing: -0.026em;
  line-height: 1.2;
  margin: 3px 0 0;
}

.action-center-head p {
  color: var(--text-secondary);
  margin: 6px 0 0;
}

button {
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  cursor: pointer;
  font: inherit;
  padding: 8px 10px;
}

button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.primary {
  align-items: center;
  background: var(--color-primary);
  border-color: transparent;
  color: #ffffff;
  display: inline-flex;
  gap: 8px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08), 0 4px 12px rgba(0, 113, 227, 0.2);
}

.primary:hover:not(:disabled) {
  background: var(--color-primary-hover);
  border-color: transparent;
  color: #ffffff;
}

.secondary {
  align-items: center;
  display: inline-flex;
  gap: 8px;
}

.action-center-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
}

.spinning {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 760px) {
  .action-center-head {
    align-items: stretch;
    flex-direction: column;
  }

  .action-center-actions {
    justify-content: flex-start;
  }
}
</style>
