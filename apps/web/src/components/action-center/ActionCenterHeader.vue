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
  <!--
    合并后的单行工具区。根节点使用 display: contents，
    让 ActionCenterPanel 的 .ap-toolbar 直接承载本组件与
    ActionCenterFilterBar 的全部子元素，props / emits 保持不变。
  -->
  <div class="action-center-head">
    <div class="action-center-head__id">
      <span class="action-center-head__eyebrow">Action Center</span>
      <h2 class="ap-toolbar__title">运营行动中心</h2>
    </div>

    <p class="ap-toolbar__meta action-center-head__meta">
      {{ date }} · 洞察事件、归因评分、状态流转和复盘队列
    </p>

    <div class="ap-toolbar__actions">
      <button
        class="secondary"
        type="button"
        :disabled="reviewing || reviewDueCount === 0 || !canWrite"
        @click="emit('evaluate-review-due')"
      >
        <CheckCircle2 :size="14" :class="{ spinning: reviewing }" />
        <span>{{ reviewing ? "复盘中" : "自动复盘" }}</span>
      </button>
      <button
        class="primary"
        type="button"
        :disabled="generating || !canWrite"
        @click="emit('generate')"
      >
        <RefreshCw :size="14" :class="{ spinning: generating }" />
        <span>{{ generating ? "生成中" : "生成洞察" }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.action-center-head {
  display: contents;
}

.action-center-head__id {
  align-items: baseline;
  display: flex;
  /* 标题是 nowrap 文案，必须按内容宽度占位；否则会被压缩后
     溢出到右侧的 meta 文本上（两者叠字）。 */
  flex: 0 0 auto;
  gap: 8px;
  min-width: 0;
  order: 1;
}

.action-center-head__eyebrow {
  /* WCAG: the xs eyebrow needs 4.5:1; the tertiary token only reaches ~3.3:1
     on the toolbar canvas. */
  color: var(--apple-label-secondary);
  font-size: var(--text-2xs);
  font-weight: 600;
  letter-spacing: 0.06em;
  white-space: nowrap;
}

.action-center-head__id h2 {
  margin: 0;
}

.action-center-head__meta {
  flex: 0 1 auto;
  margin: 0;
  order: 2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.action-center-head .ap-toolbar__actions {
  order: 5;
}

.action-center-head button {
  align-items: center;
  display: inline-flex;
  gap: 6px;
  height: var(--density-button-h);
  padding: 0 10px;
  border-radius: var(--radius-control);
  font-size: var(--text-xs);
}

.action-center-head button.primary {
  background: var(--apple-blue);
  border-color: transparent;
  box-shadow: var(--shadow-sm);
  color: var(--apple-canvas-raised);
}

.action-center-head button.primary:hover:not(:disabled) {
  background: var(--apple-blue-hover);
  border-color: transparent;
  color: var(--apple-canvas-raised);
}

.action-center-head button.secondary:hover:not(:disabled) {
  background: var(--apple-canvas-sunken);
}

.spinning {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
