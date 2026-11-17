<script setup lang="ts">
import { storeToRefs } from "pinia";
import { ElButton, ElOption, ElSelect } from "element-plus";
import { useAgentWorkspaceStore } from "../../stores/agentWorkspace";

const store = useAgentWorkspaceStore();
const { activeRun, quality, qualityDays, qualityLoading, qualityError } = storeToRefs(store);
const rate = (value: number | null) => value === null ? "暂无样本" : `${value}%`;
</script>

<template>
  <section class="runtime-metrics" aria-label="Agent 运行计量与反馈">
    <template v-if="activeRun?.metering">
      <h4>本次运行</h4>
      <p>模型尝试 {{ activeRun.metering.modelAttemptCount }} 次 · 工具调用 {{ activeRun.metering.toolCallCount }} 次</p>
      <p>输入 {{ activeRun.metering.inputTokens ?? '未报告' }} / 输出 {{ activeRun.metering.outputTokens ?? '未报告' }} Token</p>
      <p v-if="(activeRun.metering.embeddingCallCount ?? 0) > 0">语义检索 Embedding：{{ activeRun.metering.embeddingCallCount }} 次调用 · {{ activeRun.metering.embeddingInputTokens ?? '未报告' }} Token · {{ activeRun.metering.embeddingEstimatedCostUsd === null || activeRun.metering.embeddingEstimatedCostUsd === undefined ? '未计价' : `$${activeRun.metering.embeddingEstimatedCostUsd.toFixed(6)}` }}</p>
      <p v-if="!activeRun.metering.usageComplete">用量尚未完整报告</p>
      <p>估算费用：{{ activeRun.metering.estimatedCostUsd === null ? '未计价' : `$${activeRun.metering.estimatedCostUsd.toFixed(6)}` }}（非账单）</p>
      <p>端到端耗时：{{ activeRun.metering.e2eDurationMs === null ? '运行中或未记录' : `${(activeRun.metering.e2eDurationMs / 1000).toFixed(1)} 秒` }}</p>
      <p>模型阶段 {{ activeRun.metering.modelPhaseDurationMs === null ? '未记录' : `${(activeRun.metering.modelPhaseDurationMs / 1000).toFixed(1)} 秒` }}（含其中的工具执行）</p>
      <p>工具累计耗时 {{ activeRun.metering.toolDurationMs === null ? '未记录' : `${(activeRun.metering.toolDurationMs / 1000).toFixed(1)} 秒` }}</p>
    </template>
    <div class="runtime-metrics__heading">
      <h4>审批与复盘</h4>
      <ElSelect v-model="qualityDays" aria-label="Agent 统计周期" size="small" @change="store.refreshQuality()">
        <ElOption v-for="days in [7, 30, 90]" :key="days" :label="`近 ${days} 天`" :value="days" />
      </ElSelect>
    </div>
    <p v-if="qualityLoading">正在汇总运行与审批记录…</p>
    <p v-else-if="qualityError">{{ qualityError }} <ElButton text @click="store.refreshQuality()">重试</ElButton></p>
    <template v-else-if="quality">
      <p>{{ quality.runCount }} 次运行 · {{ quality.modelRunCount }} 次含模型调用</p>
      <p v-if="(quality.embeddingCallCount ?? 0) > 0">语义检索 Embedding：{{ quality.embeddingCallCount }} 次调用 · {{ quality.embeddingInputTokens ?? '未报告' }} Token</p>
      <p>E2E P50 / P95：{{ quality.e2eP50Ms === null ? '暂无样本' : `${(quality.e2eP50Ms / 1000).toFixed(1)}s / ${(quality.e2eP95Ms! / 1000).toFixed(1)}s` }}</p>
      <p>采纳率 {{ rate(quality.adoptionRate) }} · 修改率 {{ rate(quality.modificationRate) }} · 驳回率 {{ rate(quality.rejectionRate) }}</p>
      <p>{{ quality.proposalCount }} 个原始提案，{{ quality.decidedProposalCount }} 个已有决策；修改版本合并计数。</p>
      <p>任务复盘确认率 {{ rate(quality.taskConfirmationRate) }}（{{ quality.reviewedTaskCount }} 个已复盘任务）</p>
      <ul v-if="quality.rejectionReasons.length">
        <li v-for="item in quality.rejectionReasons" :key="item.reason">驳回：{{ item.reason }} · {{ item.count }} 次</li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.runtime-metrics { padding: 12px 0; border-bottom: 1px solid var(--border-color); font-size: 12px; }
.runtime-metrics h4 { margin: 0 0 8px; }
.runtime-metrics p { margin: 6px 0; color: var(--text-secondary); }
.runtime-metrics__heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; }
.runtime-metrics__heading .el-select { width: 110px; }
</style>
