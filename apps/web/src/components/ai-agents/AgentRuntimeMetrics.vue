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
      <h4 class="runtime-metrics__title">本次运行</h4>
      <dl class="runtime-metrics__list">
        <div>
          <dt>模型与工具</dt>
          <dd>
            模型尝试 {{ activeRun.metering.modelAttemptCount }} 次 · 工具调用 {{ activeRun.metering.toolCallCount }} 次
          </dd>
        </div>
        <div>
          <dt>Token</dt>
          <dd>输入 {{ activeRun.metering.inputTokens ?? '未报告' }} / 输出 {{ activeRun.metering.outputTokens ?? '未报告' }}</dd>
        </div>
        <div>
          <dt>费用</dt>
          <dd>
            {{ activeRun.metering.estimatedCostUsd === null ? '未计价' : `$${activeRun.metering.estimatedCostUsd.toFixed(6)}` }}
            <small>非账单口径</small>
          </dd>
        </div>
        <div>
          <dt>端到端</dt>
          <dd>
            {{ activeRun.metering.e2eDurationMs === null ? '运行中或未记录' : `${(activeRun.metering.e2eDurationMs / 1000).toFixed(1)} 秒` }}
          </dd>
        </div>
        <div>
          <dt>模型阶段</dt>
          <dd>
            {{ activeRun.metering.modelPhaseDurationMs === null ? '未记录' : `${(activeRun.metering.modelPhaseDurationMs / 1000).toFixed(1)} 秒` }}
            <small>含其中的工具执行</small>
          </dd>
        </div>
        <div>
          <dt>工具耗时</dt>
          <dd>
            {{ activeRun.metering.toolDurationMs === null ? '未记录' : `${(activeRun.metering.toolDurationMs / 1000).toFixed(1)} 秒` }}
          </dd>
        </div>
        <div v-if="(activeRun.metering.embeddingCallCount ?? 0) > 0">
          <dt>语义检索</dt>
          <dd>
            Embedding {{ activeRun.metering.embeddingCallCount }} 次调用 · {{ activeRun.metering.embeddingInputTokens ?? '未报告' }} Token
            <small>
              {{ activeRun.metering.embeddingEstimatedCostUsd === null || activeRun.metering.embeddingEstimatedCostUsd === undefined ? '未计价' : `$${activeRun.metering.embeddingEstimatedCostUsd.toFixed(6)}` }}
            </small>
          </dd>
        </div>
      </dl>
      <p v-if="!activeRun.metering.usageComplete" class="runtime-metrics__warning">用量尚未完整报告</p>
    </template>

    <div class="runtime-metrics__heading">
      <h4 class="runtime-metrics__title">审批与复盘</h4>
      <ElSelect v-model="qualityDays" aria-label="Agent 统计周期" size="small" @change="store.refreshQuality()">
        <ElOption v-for="days in [7, 30, 90]" :key="days" :label="`近 ${days} 天`" :value="days" />
      </ElSelect>
    </div>
    <p v-if="qualityLoading" class="runtime-metrics__state">正在汇总运行与审批记录…</p>
    <p v-else-if="qualityError" class="runtime-metrics__state is-error">
      {{ qualityError }} <ElButton text @click="store.refreshQuality()">重试</ElButton>
    </p>
    <template v-else-if="quality">
      <dl class="runtime-metrics__list">
        <div>
          <dt>运行</dt>
          <dd>{{ quality.runCount }} 次运行 · {{ quality.modelRunCount }} 次含模型调用</dd>
        </div>
        <div>
          <dt>E2E 延迟</dt>
          <dd>
            P50 / P95：{{ quality.e2eP50Ms === null ? '暂无样本' : `${(quality.e2eP50Ms / 1000).toFixed(1)}s / ${(quality.e2eP95Ms! / 1000).toFixed(1)}s` }}
          </dd>
        </div>
        <div>
          <dt>采纳率</dt>
          <dd>{{ rate(quality.adoptionRate) }}</dd>
        </div>
        <div>
          <dt>修改率</dt>
          <dd>{{ rate(quality.modificationRate) }}</dd>
        </div>
        <div>
          <dt>驳回率</dt>
          <dd>{{ rate(quality.rejectionRate) }}</dd>
        </div>
        <div>
          <dt>提案</dt>
          <dd>
            {{ quality.proposalCount }} 个原始提案 · {{ quality.decidedProposalCount }} 个已有决策
            <small>修改版本合并计数</small>
          </dd>
        </div>
        <div>
          <dt>任务复盘</dt>
          <dd>
            确认率 {{ rate(quality.taskConfirmationRate) }}
            <small>{{ quality.reviewedTaskCount }} 个已复盘任务</small>
          </dd>
        </div>
      </dl>
      <p v-if="(quality.embeddingCallCount ?? 0) > 0" class="runtime-metrics__note">
        语义检索 Embedding：{{ quality.embeddingCallCount }} 次调用 · {{ quality.embeddingInputTokens ?? '未报告' }} Token
      </p>
      <ul v-if="quality.rejectionReasons.length" class="runtime-metrics__reasons">
        <li v-for="item in quality.rejectionReasons" :key="item.reason">
          <span>驳回：{{ item.reason }}</span>
          <small>{{ item.count }} 次</small>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.runtime-metrics {
  border-bottom: 1px solid var(--border-color);
  font-size: 12px;
  padding: 14px 18px 16px;
}
.runtime-metrics__title {
  color: var(--apple-label);
  font-size: 12px;
  font-weight: 650;
  letter-spacing: -0.01em;
  margin: 0;
}
.runtime-metrics__heading {
  align-items: center;
  border-top: 1px solid var(--border-soft);
  display: flex;
  gap: 12px;
  justify-content: space-between;
  margin: 14px 0 0;
  padding-top: 12px;
}
/* Without a "本次运行" block the heading opens the section, so it must not
   draw a separator against nothing. */
.runtime-metrics__heading:first-child {
  border-top: 0;
  margin-top: 0;
  padding-top: 0;
}
.runtime-metrics__heading .el-select {
  flex: none;
  width: 104px;
}
.runtime-metrics__list {
  display: grid;
  margin: 8px 0 0;
}
.runtime-metrics__list > div {
  align-items: baseline;
  border-top: 1px solid var(--border-soft);
  display: grid;
  gap: 10px;
  grid-template-columns: 72px minmax(0, 1fr);
  padding: 7px 0;
}
.runtime-metrics__list dt {
  color: var(--apple-label-tertiary);
  font-size: 11px;
  line-height: 1.55;
  white-space: nowrap;
}
.runtime-metrics__list dd {
  color: var(--apple-label);
  font-size: 12px;
  line-height: 1.55;
  margin: 0;
  overflow-wrap: anywhere;
}
.runtime-metrics__list dd small {
  color: var(--apple-label-tertiary);
  display: block;
  font-size: 11px;
  margin-top: 1px;
}
.runtime-metrics__state {
  color: var(--apple-label-secondary);
  margin: 10px 0 0;
}
.runtime-metrics__state.is-error {
  color: var(--apple-red-text);
}
.runtime-metrics__warning {
  color: var(--apple-orange-text);
  margin: 10px 0 0;
}
.runtime-metrics__note {
  color: var(--apple-label-tertiary);
  font-size: 11px;
  margin: 10px 0 0;
}
.runtime-metrics__reasons {
  display: grid;
  gap: 6px;
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
}
.runtime-metrics__reasons li {
  align-items: baseline;
  display: flex;
  gap: 8px;
  justify-content: space-between;
}
.runtime-metrics__reasons span {
  color: var(--apple-label-secondary);
  overflow-wrap: anywhere;
}
.runtime-metrics__reasons small {
  color: var(--apple-label-tertiary);
  flex: none;
}
</style>
