<script setup lang="ts">
import { BrainCircuit, RefreshCw, Sparkles } from "@lucide/vue";
import { computed, ref } from "vue";
import { ElAlert, ElButton, ElCard, ElScrollbar, ElSegmented } from "element-plus";
import { renderSafeMarkdown } from "../../utils/safe-markdown";

const props = defineProps<{
  modelValue: string;
  options: Array<{ value: string; label: string }>;
  markdown: string;
  showAiStatus: boolean;
  aiStatus: {
    type: "success" | "error" | "info";
    title: string;
  };
  reportWriterLoading: boolean;
  reportWriterDisabled: boolean;
  aiDisabled: boolean;
  hasAiSummary: boolean;
}>();

const showSource = ref(false);
const rendered = computed(() => renderSafeMarkdown(props.markdown));

const emit = defineEmits<{
  "update:modelValue": [value: string];
  requestReportWriter: [];
  requestAiSummary: [];
}>();
</script>

<template>
  <ElCard shadow="never" class="report-card report-reader-card">
    <template #header>
      <div class="report-toolbar">
        <ElSegmented
          :model-value="modelValue"
          :options="options"
          @update:model-value="emit('update:modelValue', String($event))"
        />
        <ElButton :aria-pressed="showSource" @click="showSource = !showSource">
          {{ showSource ? "阅读视图" : "查看源码" }}
        </ElButton>
        <ElButton
          :loading="reportWriterLoading"
          :disabled="reportWriterDisabled"
          @click="emit('requestReportWriter')"
        >
          <Sparkles :size="15" />
          <span>AI 生成报告</span>
        </ElButton>
        <ElButton type="primary" :disabled="aiDisabled" @click="emit('requestAiSummary')">
          <RefreshCw :size="15" />
          <span>{{ hasAiSummary ? "刷新 AI" : "生成 AI" }}</span>
        </ElButton>
      </div>
    </template>

    <ElAlert
      v-if="showAiStatus"
      :title="aiStatus.title"
      :type="aiStatus.type"
      :closable="false"
      show-icon
      class="ai-status"
    >
      <template #icon><BrainCircuit :size="16" /></template>
    </ElAlert>

    <ElScrollbar class="report-scroll">
      <details v-if="!showSource && rendered.headings.length > 1" class="report-toc">
        <summary>报告目录（{{ rendered.headings.length }} 个章节）</summary>
        <nav aria-label="报告目录">
          <a
            v-for="heading in rendered.headings"
            :key="heading.id"
            :href="`#${heading.id}`"
            :class="`level-${heading.level}`"
          >{{ heading.text }}</a>
        </nav>
      </details>
      <article v-if="!showSource" class="report-markdown" v-html="rendered.html"></article>
      <pre v-else class="report">{{ markdown }}</pre>
    </ElScrollbar>
  </ElCard>
</template>

<style scoped>
.report-reader-card {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}

.report-reader-card :deep(.el-card__body) {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
}

.report-toolbar {
  align-items: center;
  display: flex;
  gap: 10px;
  justify-content: space-between;
}

.report-toolbar :deep(.el-button span) {
  align-items: center;
  display: inline-flex;
  gap: 6px;
}

.ai-status {
  margin-bottom: 10px;
}

.report-scroll {
  flex: 1 1 auto;
  min-height: 420px;
}

pre.report {
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--apple-separator);
  border-radius: 6px;
  color: var(--apple-label);
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 12px;
  line-height: 1.7;
  margin: 0;
  min-height: 420px;
  overflow-wrap: anywhere;
  padding: 20px;
  white-space: pre-wrap;
}

.report-toc { margin-bottom: 10px; }
.report-toc summary { color: var(--apple-label-secondary); cursor: pointer; font-size: 12px; }
.report-toc nav { display: grid; gap: 4px; margin-top: 8px; }
.report-toc a { color: var(--apple-blue); font-size: 12px; text-decoration: none; }
.report-toc a.level-2 { padding-left: 12px; }
.report-toc a.level-3, .report-toc a.level-4, .report-toc a.level-5, .report-toc a.level-6 { padding-left: 24px; }
.report-markdown { color: var(--apple-label); font-size: 13px; line-height: 1.75; min-height: 420px; overflow-wrap: anywhere; }
.report-markdown :deep(h1), .report-markdown :deep(h2), .report-markdown :deep(h3), .report-markdown :deep(h4) { line-height: 1.35; margin: 20px 0 8px; scroll-margin-top: 12px; }
.report-markdown :deep(h1) { font-size: 22px; }
.report-markdown :deep(h2) { font-size: 18px; }
.report-markdown :deep(h3) { font-size: 15px; }
.report-markdown :deep(p), .report-markdown :deep(ul), .report-markdown :deep(ol), .report-markdown :deep(blockquote) { margin: 8px 0; }
.report-markdown :deep(ul), .report-markdown :deep(ol) { padding-left: 22px; }
.report-markdown :deep(blockquote) { border-left: 3px solid var(--apple-separator); color: var(--apple-label-secondary); padding-left: 12px; }
.report-markdown :deep(code) { background: var(--apple-canvas-sunken); border-radius: 4px; font-family: "SFMono-Regular", Consolas, monospace; font-size: 12px; padding: 1px 4px; }
.report-markdown :deep(pre) { background: var(--apple-canvas-sunken); border: 1px solid var(--apple-separator); border-radius: 6px; overflow: auto; padding: 12px; }
.report-markdown :deep(pre code) { background: transparent; padding: 0; white-space: pre; }
.report-markdown :deep(a) { color: var(--apple-blue); }
.report-markdown :deep(.md-table-wrap) { overflow-x: auto; }
.report-markdown :deep(table) { border-collapse: collapse; font-size: 12px; min-width: 420px; width: 100%; }
.report-markdown :deep(th), .report-markdown :deep(td) { border-bottom: 1px solid var(--apple-separator); padding: 7px 9px; text-align: left; vertical-align: top; }
.report-markdown :deep(th) { background: var(--apple-canvas-sunken); font-weight: 600; }

@media (max-width: 720px) {
  .report-toolbar {
    align-items: stretch;
    flex-direction: column;
  }

  .report-toolbar :deep(.el-segmented) {
    overflow-x: auto;
    width: 100%;
  }
}
</style>
