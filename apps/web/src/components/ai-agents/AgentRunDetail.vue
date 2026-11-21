<script setup lang="ts">
import { ElButton, ElTag, ElTooltip } from "element-plus";
import { Bot, CheckCircle2, Clock3, ShieldCheck, ThumbsDown, ThumbsUp, TriangleAlert } from "@lucide/vue";
import type { AiActionFeedbackValue, AiRun } from "@amazon-monitor/shared";
import { agentLabels, formatAgentRunTime, priorityTypes, statusTypes } from "./ai-agent-display";
import AgentActionTaskButton from "../AgentActionTaskButton.vue";
import ListingRewriteDraftPanel from "../listing-health/ListingRewriteDraftPanel.vue";
import ReviewVocArtifactPanel from "../review-voc/ReviewVocArtifactPanel.vue";
import AdsOptimizationArtifactPanel from "../ads/AdsOptimizationArtifactPanel.vue";
import ProductLaunchBriefPanel from "../categories/ProductLaunchBriefPanel.vue";
import { useWriteAccess } from "../../composables/useWriteAccess";
import { isAiDataFreshnessSafe } from "../../utils/ai-data-freshness";
import AgentDataFreshness from "./AgentDataFreshness.vue";

const { canWrite } = useWriteAccess("manage_workflow");

defineProps<{
  run: AiRun | null;
  feedbackLoadingKey: string | null;
}>();

defineEmits<{
  feedback: [runId: number, actionIndex: number, value: AiActionFeedbackValue];
}>();
</script>

<template>
  <aside class="panel agent-detail-panel">
    <div v-if="!run" class="empty-state">
      <Bot :size="28" />
      <p>未选择 Agent 运行记录。</p>
    </div>
    <template v-else>
      <div class="panel-head">
        <div>
          <h2>{{ agentLabels[run.agentType] }}</h2>
          <span>{{ run.model.startsWith('deterministic-') ? '规则辅助分析' : '模型 Agent' }} · {{ run.model }}</span>
        </div>
        <ElTag :type="statusTypes[run.status]" effect="light">{{ run.status }}</ElTag>
      </div>

      <section class="agent-detail-grid">
        <div>
          <span>运行 ID</span>
          <strong>#{{ run.id }}</strong>
        </div>
        <div>
          <span>创建时间</span>
          <strong>{{ formatAgentRunTime(run.createdAt) }}</strong>
        </div>
        <div>
          <span>置信度</span>
          <strong>{{ run.output ? `${Math.round(run.output.confidence * 100)}%` : "-" }}</strong>
        </div>
        <div>
          <span>行动项</span>
          <strong>{{ run.output?.recommended_actions.length ?? 0 }}</strong>
        </div>
      </section>

      <section v-if="run.errorMessage" class="agent-failure">
        <TriangleAlert :size="16" />
        <p>{{ run.errorMessage }}</p>
      </section>

      <template v-if="run.output">
        <AgentDataFreshness
          v-if="run.output.dataFreshness"
          :freshness="run.output.dataFreshness"
        />

        <section class="agent-output-section">
          <h3><CheckCircle2 :size="15" /> 摘要</h3>
          <p>{{ run.output.summary }}</p>
        </section>

        <section class="agent-output-section">
          <h3><Clock3 :size="15" /> 证据</h3>
          <ul>
            <li v-for="item in run.output.evidence" :key="item">{{ item }}</li>
          </ul>
        </section>

        <section
          v-if="run.output.artifacts?.listingRewrite && isAiDataFreshnessSafe(run.output.dataFreshness)"
          class="agent-output-section"
        >
          <ListingRewriteDraftPanel :draft="run.output.artifacts.listingRewrite" />
        </section>

        <section
          v-if="run.output.artifacts?.reviewVoc && isAiDataFreshnessSafe(run.output.dataFreshness)"
          class="agent-output-section"
        >
          <ReviewVocArtifactPanel :artifact="run.output.artifacts.reviewVoc" />
        </section>

        <section
          v-if="run.output.artifacts?.adsOptimization && isAiDataFreshnessSafe(run.output.dataFreshness)"
          class="agent-output-section"
        >
          <AdsOptimizationArtifactPanel :artifact="run.output.artifacts.adsOptimization" />
        </section>

        <section
          v-if="!isAiDataFreshnessSafe(run.output.dataFreshness) && (
            run.output.artifacts?.listingRewrite
            || run.output.artifacts?.reviewVoc
            || run.output.artifacts?.adsOptimization
          )"
          class="agent-output-section agent-muted"
        >
          证据刷新完成后再显示可复制的执行产物。
        </section>

        <section v-if="run.output.artifacts?.productLaunchBrief" class="agent-output-section">
          <ProductLaunchBriefPanel
            :brief="run.output.artifacts.productLaunchBrief"
            :run-id="run.id"
            :data-freshness="run.output.dataFreshness"
          />
        </section>

        <section class="agent-output-section">
          <h3><ShieldCheck :size="15" /> 需审批的行动项</h3>
          <div v-if="run.output.recommended_actions.length" class="agent-actions">
            <article v-for="(action, actionIndex) in run.output.recommended_actions" :key="`${action.priority}:${action.action}`">
              <ElTag size="small" :type="priorityTypes[action.priority]">{{ action.priority }}</ElTag>
              <strong>{{ action.action }}</strong>
              <p>{{ action.reason }}</p>
              <small>{{ action.risk }}</small>
              <AgentActionTaskButton
                :run-id="run.id"
                :agent-type="run.agentType"
                :output="run.output"
                :action="action"
              />
              <div v-if="canWrite" class="agent-action-feedback" aria-label="AI 建议反馈">
                <span>这个建议有帮助吗？</span>
                <ElTooltip content="有帮助" placement="top">
                  <ElButton
                    circle
                    size="small"
                    :loading="feedbackLoadingKey === `${run.id}:${actionIndex}`"
                    :type="run.actionFeedback.find((item) => item.actionIndex === actionIndex)?.value === 'up' ? 'primary' : 'default'"
                    aria-label="点赞 AI 建议"
                    @click="$emit('feedback', run.id, actionIndex, 'up')"
                  >
                    <ThumbsUp :size="14" />
                  </ElButton>
                </ElTooltip>
                <ElTooltip content="没有帮助" placement="top">
                  <ElButton
                    circle
                    size="small"
                    :disabled="feedbackLoadingKey === `${run.id}:${actionIndex}`"
                    :type="run.actionFeedback.find((item) => item.actionIndex === actionIndex)?.value === 'down' ? 'danger' : 'default'"
                    aria-label="点踩 AI 建议"
                    @click="$emit('feedback', run.id, actionIndex, 'down')"
                  >
                    <ThumbsDown :size="14" />
                  </ElButton>
                </ElTooltip>
              </div>
            </article>
          </div>
          <p v-else class="agent-muted">暂无建议行动。</p>
        </section>

        <details class="agent-context">
          <summary>输入上下文</summary>
          <pre>{{ run.inputContextJson }}</pre>
        </details>
      </template>
    </template>
  </aside>
</template>

<style scoped>
.agent-detail-panel {
  min-width: 0;
}

.agent-detail-grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  margin-bottom: 14px;
}

.agent-detail-grid div {
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  display: grid;
  gap: 4px;
  min-width: 0;
  padding: 10px;
}

.agent-detail-grid span,
.agent-output-section small {
  color: var(--apple-label-tertiary);
  font-size: 12px;
}

.agent-detail-grid strong {
  color: var(--apple-label);
}

.agent-failure,
.agent-output-section h3 {
  align-items: center;
  display: flex;
}

.agent-failure {
  background: var(--apple-orange-tint);
  border: 1px solid var(--apple-orange-tint);
  border-radius: 8px;
  color: var(--apple-orange-text);
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px;
}

.agent-failure p,
.agent-output-section p {
  margin: 0;
}

.agent-output-section {
  border-top: 1px solid var(--apple-separator);
  display: grid;
  gap: 10px;
  padding: 14px 0;
}

.agent-output-section h3 {
  color: var(--apple-label);
  font-size: 13px;
  gap: 6px;
  margin: 0;
  text-transform: uppercase;
}

.agent-output-section ul {
  color: var(--apple-label-secondary);
  display: grid;
  gap: 6px;
  margin: 0;
  padding-left: 18px;
}

.agent-actions {
  display: grid;
  gap: 10px;
}

.agent-actions article {
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  display: grid;
  gap: 6px;
  padding: 10px;
}

.agent-actions strong {
  color: var(--apple-label);
}

.agent-action-feedback {
  align-items: center;
  border-top: 1px solid var(--apple-separator);
  display: flex;
  gap: 6px;
  margin-top: 2px;
  padding-top: 8px;
}

.agent-action-feedback span {
  color: var(--apple-label-tertiary);
  font-size: 12px;
  margin-right: auto;
}

.agent-muted {
  color: var(--apple-label-tertiary);
}

.agent-context {
  border-top: 1px solid var(--apple-separator);
  padding-top: 12px;
}

.agent-context summary {
  color: var(--apple-label);
  cursor: pointer;
  font-size: 13px;
  font-weight: 700;
}

.agent-context pre {
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--apple-separator);
  border-radius: 8px;
  font-size: 12px;
  max-height: 280px;
  overflow: auto;
  padding: 10px;
  white-space: pre-wrap;
}

@media (max-width: 760px) {
  .agent-detail-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
