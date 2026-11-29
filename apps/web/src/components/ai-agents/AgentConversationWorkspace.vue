<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { storeToRefs } from "pinia";
import {
  ElButton,
  ElEmpty,
  ElInput,
  ElMessageBox,
  ElOption,
  ElSelect,
  ElTag,
} from "element-plus";
import { ArrowUp, Download, Plus, RefreshCw, ShieldCheck, Sparkles } from "@lucide/vue";
import type { ActionProposal, AgentTaskType } from "@amazon-monitor/shared";
import { agentApi } from "../../api-agent";
import { useAgentWorkspaceStore } from "../../stores/agentWorkspace";
import AgentRuntimeMetrics from "./AgentRuntimeMetrics.vue";
import ReviewEvidenceWorkbench from "./ReviewEvidenceWorkbench.vue";

const store = useAgentWorkspaceStore();
const {
  sessions,
  selectedSession,
  selectedSessionId,
  activeRun,
  actions,
  loading,
  submitting,
  actionLoadingId,
  error,
  selectedEvidence, evidenceLoading, evidenceError,
} = storeToRefs(store);
const prompt = ref("");
const taskType = ref<AgentTaskType | "auto">("auto");
const categoryId = ref<number | undefined>();
const asin = ref("");
const marketplace = ref("amazon.com");
const exportingAudit = ref(false);
const reviewSourceType = ref<"authorized_import" | "synthetic">("authorized_import");

const runActions = computed(() => {
  const runId = activeRun.value?.id;
  return actions.value.filter((action) => !runId || action.runId === runId);
});
const trace = computed(() => activeRun.value?.events ?? []);

const quickTasks = [
  { label: "Top50 新品", type: "investigation" as const, prompt: "最近 7 天哪些新品进入 Top50？请给出证据和风险边界。" },
  { label: "ASIN 深度调查", type: "investigation" as const, prompt: "调查这个 ASIN 的 BSR、关键词、价格、Coupon、评论与 Listing 变化。" },
  { label: "每日巡检", type: "patrol" as const, prompt: "执行今天的类目巡检，识别排名、价格、评论和品牌份额异常。" },
];

function applyQuickTask(item: typeof quickTasks[number]): void {
  prompt.value = item.prompt;
  taskType.value = item.type;
}

async function submit(): Promise<void> {
  const text = prompt.value.trim();
  if (!text) return;
  const normalizedAsin = asin.value.trim().toUpperCase();
  const reviewText = /差评|痛点|\bvoc\b|\bq\s*&?\s*a\b|评论.*(?:正文|文本|内容|主题|情感|原因)|review.*(?:text|theme|sentiment|reason|complaint)/iu.test(text);
  const datasets = reviewText
    ? (normalizedAsin && categoryId.value ? ["review_text", "category", "keyword", "price", "promotion", "review", "listing"] as const : ["review_text"] as const)
    : normalizedAsin
      ? ["keyword", "price", "promotion", "review", "listing"] as const
      : ["category"] as const;
  await store.startRun({
    input: text,
    ...(taskType.value !== "auto" ? { taskType: taskType.value } : {}),
    freshness: {
      datasets: [...datasets],
      ...(categoryId.value ? { categoryId: categoryId.value } : {}),
      ...(normalizedAsin ? { asin: normalizedAsin } : {}),
      marketplace: marketplace.value,
      maxAgeHours: normalizedAsin ? 6 : 24,
      ...(reviewText ? { reviewSourceType: reviewSourceType.value } : {}),
    },
  });
  if (!error.value) prompt.value = "";
}

async function modify(proposal: ActionProposal): Promise<void> {
  const { value } = await ElMessageBox.prompt(
    "修改后会生成新版本，旧版本立即失效并需要重新批准。",
    "修改行动提案",
    { inputValue: proposal.title, inputPattern: /\S+/, inputErrorMessage: "标题不能为空" },
  );
  await store.modify(proposal, value);
}

async function executeL3(proposal: ActionProposal): Promise<void> {
  await ElMessageBox.confirm(
    "这是 L3 高风险行动。确认执行后可能产生外部通知或批量操作，且不会自动重试不确定结果。",
    "二次确认",
    { confirmButtonText: "确认执行", cancelButtonText: "取消", type: "warning" },
  );
  await store.execute(proposal, true);
}

async function reject(proposal: ActionProposal): Promise<void> {
  const { value } = await ElMessageBox.prompt("可填写驳回原因，便于后续复盘。", "驳回行动提案", {
    inputPlaceholder: "例如：证据不足、时机不合适、已有处理方案",
  });
  await store.reject(proposal, value?.trim() || undefined);
}

async function exportAudit(): Promise<void> {
  if (!activeRun.value) return;
  exportingAudit.value = true;
  try {
    const content = JSON.stringify(
      await agentApi.getAudit(activeRun.value.id),
      null,
      2,
    );
    const suggestedName = `agent-audit-run-${activeRun.value.id}.json`;
    if (window.amazonMonitorDesktop) {
      await window.amazonMonitorDesktop.exportFile({ content, suggestedName });
      return;
    }
    const url = URL.createObjectURL(new Blob([content], {
      type: "application/json;charset=utf-8",
    }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = suggestedName;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "导出审计失败";
  } finally {
    exportingAudit.value = false;
  }
}

onMounted(() => {
  if (sessions.value.length === 0) void store.fetchWorkspace();
});
</script>

<template>
  <section class="agent-cockpit">
    <aside class="agent-cockpit__rail panel">
      <div class="agent-cockpit__rail-head">
        <div>
          <p class="eyebrow">会话</p>
          <h2 class="agent-cockpit__rail-title">运营对话</h2>
        </div>
        <ElButton circle :icon="Plus" aria-label="新建会话" @click="store.createSession()" />
      </div>
      <div v-if="sessions.length" class="agent-session-list">
        <button
          v-for="session in sessions"
          :key="session.id"
          class="agent-session"
          :class="{ 'is-active': session.id === selectedSessionId }"
          type="button"
          @click="store.selectSession(session.id)"
        >
          <span>{{ session.title }}</span>
          <time>{{ new Date(session.updatedAt).toLocaleDateString() }}</time>
        </button>
      </div>
      <ElEmpty v-else :image-size="48" description="还没有 Agent 会话">
        <ElButton type="primary" @click="store.createSession()">创建第一条会话</ElButton>
      </ElEmpty>
    </aside>

    <main class="agent-cockpit__conversation panel">
      <header class="agent-conversation__head">
        <div>
          <p class="eyebrow">Single Agent · Evidence First</p>
          <h2>{{ selectedSession?.title ?? "Amazon 运营 Agent" }}</h2>
        </div>
        <ElTag :type="activeRun?.output?.freshness.status === 'fresh' ? 'success' : 'warning'" effect="plain">
          {{ activeRun?.status ?? "待命" }}
        </ElTag>
      </header>

      <div class="agent-quick-tasks">
        <button v-for="item in quickTasks" :key="item.label" type="button" @click="applyQuickTask(item)">
          <Sparkles :size="14" /> {{ item.label }}
        </button>
      </div>

      <div class="agent-thread">
        <article
          v-for="message in selectedSession?.messages ?? []"
          :key="message.id"
          class="agent-message"
          :class="`is-${message.role}`"
        >
          <span>{{ message.role === "user" ? "你" : "Agent" }}</span>
          <p>{{ message.content }}</p>
        </article>

        <template v-if="activeRun?.output">
          <article class="agent-answer">
            <div class="agent-answer__title">
              <ShieldCheck :size="18" />
              <strong>{{ activeRun.output.summary }}</strong>
            </div>
            <div class="agent-freshness-strip" :data-status="activeRun.output.freshness.status">
              <span v-if="activeRun.output.reportStatus">{{ activeRun.output.reportStatus === 'complete' ? '事实已核验' : activeRun.output.reportStatus === 'partial' ? '部分证据可用' : '证据不足' }}</span>
              <span>新鲜度 {{ activeRun.output.freshness.status }}</span>
              <span>门槛 {{ activeRun.output.freshness.maxAgeHours }}h</span>
              <span v-if="activeRun.output.freshness.dataGaps.length">
                缺口 {{ activeRun.output.freshness.dataGaps.length }}
              </span>
            </div>
            <div class="agent-conclusions">
              <article v-for="(item, index) in activeRun.output.conclusions" :key="index">
                <span class="agent-confidence">{{ Math.round(item.confidence * 100) }}%</span>
                <p>{{ item.text }}</p>
                <small>{{ item.kind === 'hypothesis' ? '待验证假设 · ' : '' }}{{ item.evidenceRefs.length }} 条证据 · {{ item.snapshotRefs.length }} 个快照</small>
                <div>
                  <ElButton v-for="reference in item.evidenceRefs.filter(ref => ref.kind === 'review_document')" :key="reference.id" text size="small" @click="store.openEvidence(reference)">{{ reference.label }} · 查看原文</ElButton>
                </div>
              </article>
            </div>
          </article>
        </template>
        <div v-else-if="activeRun" class="agent-running">
          <span class="agent-running__pulse" />
          Agent 正在执行 {{ activeRun.status }}，工具过程会显示在右侧。
        </div>
      </div>

      <footer class="agent-composer">
        <ElInput
          v-model="prompt"
          type="textarea"
          :rows="3"
          resize="none"
          placeholder="描述你要调查的问题。Agent 会先检查数据新鲜度，再调用受限工具。"
          @keydown.ctrl.enter.prevent="submit"
        />
        <div class="agent-composer__scope">
          <ElSelect v-model="taskType" aria-label="任务类型">
            <ElOption label="自动识别" value="auto" />
            <ElOption label="查询" value="query" />
            <ElOption label="调查" value="investigation" />
            <ElOption label="巡检" value="patrol" />
            <ElOption label="报告" value="report" />
          </ElSelect>
          <ElInput v-model.number="categoryId" type="number" placeholder="类目 ID（ASIN 趋势和对比必填）" />
          <ElInput v-model="asin" maxlength="10" placeholder="ASIN（可选）" />
          <ElInput v-model="marketplace" placeholder="站点" />
          <ElSelect v-model="reviewSourceType" aria-label="评论数据来源">
            <ElOption label="已授权评论" value="authorized_import" />
            <ElOption label="合成评论（开发）" value="synthetic" />
          </ElSelect>
          <ElButton type="primary" :loading="submitting" :disabled="!prompt.trim()" @click="submit">
            <template #icon><ArrowUp :size="15" /></template>
            运行
          </ElButton>
        </div>
        <p v-if="error" class="agent-workspace-error">{{ error }}</p>
      </footer>
    </main>

    <aside class="agent-cockpit__evidence panel">
      <header>
        <div>
          <p class="eyebrow">运行台账</p>
          <h3>步骤与审批</h3>
        </div>
        <div class="agent-ledger-actions">
          <ElButton
            :icon="Download"
            text
            :disabled="!activeRun"
            :loading="exportingAudit"
            @click="exportAudit"
          >
            导出审计
          </ElButton>
          <ElButton :icon="RefreshCw" text :loading="loading" @click="store.fetchWorkspace()">刷新</ElButton>
        </div>
      </header>
      <AgentRuntimeMetrics />
      <ReviewEvidenceWorkbench />
      <section v-if="selectedEvidence || evidenceLoading || evidenceError" class="agent-evidence-detail" aria-label="引用原文">
        <ElButton text size="small" @click="store.closeEvidence()">关闭原文</ElButton>
        <p v-if="evidenceLoading">正在读取本次运行归档…</p>
        <p v-else-if="evidenceError" role="alert">{{ evidenceError }}</p>
        <template v-else-if="selectedEvidence?.review">
          <ElTag v-if="selectedEvidence.review.sourceType === 'synthetic'" type="warning">合成数据 · 开发验收</ElTag>
          <h4>{{ selectedEvidence.review.title }}</h4>
          <p>{{ selectedEvidence.marketplace }} · {{ selectedEvidence.asin }} · {{ selectedEvidence.review.reviewedAt }}</p>
          <p style="white-space: pre-wrap">{{ selectedEvidence.review.content }}</p>
          <small>来源：{{ selectedEvidence.review.sourceReference }} · 本次运行引用归档</small>
        </template>
      </section>
      <ol class="agent-trace">
        <li v-for="event in trace" :key="event.id">
          <span>{{ event.sequence }}</span>
          <div><strong>{{ event.type }}</strong><small>{{ JSON.stringify(event.payload) }}</small></div>
        </li>
      </ol>
      <div class="agent-proposals">
        <article v-for="proposal in runActions" :key="proposal.id" class="agent-proposal">
          <div>
            <ElTag size="small" :type="proposal.riskLevel === 'L3' ? 'danger' : 'warning'">
              {{ proposal.riskLevel }}
            </ElTag>
            <small>v{{ proposal.version }} · {{ proposal.status }}</small>
          </div>
          <h4>{{ proposal.title }}</h4>
          <details v-if="proposal.evidenceRefs?.length">
            <summary>{{ proposal.evidenceRefs.length }} 条已核验证据</summary>
            <ul>
              <li v-for="reference in proposal.evidenceRefs" :key="`${reference.kind}:${reference.id}`" :title="reference.id">
                {{ reference.label }} · {{ reference.observedAt ?? '日期未知' }}
              </li>
            </ul>
          </details>
          <small v-else-if="proposal.supersedesProposalId">人工修改后的版本尚未关联核验证据。</small>
          <div v-if="proposal.status === 'pending'" class="agent-proposal__actions">
            <ElButton size="small" :loading="actionLoadingId === proposal.id" @click="store.approve(proposal)">批准</ElButton>
            <ElButton size="small" @click="modify(proposal)">修改</ElButton>
            <ElButton size="small" type="danger" text @click="reject(proposal)">拒绝</ElButton>
          </div>
          <ElButton
            v-else-if="proposal.status === 'approved' && proposal.riskLevel === 'L3'"
            size="small"
            type="danger"
            @click="executeL3(proposal)"
          >
            二次确认并执行
          </ElButton>
        </article>
      </div>
    </aside>
  </section>
</template>

<style scoped src="../../styles/agent-workspace.css"></style>
