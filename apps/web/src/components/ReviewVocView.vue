<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import {
  ElButton,
  ElDialog,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElPagination,
  ElSelect,
  ElTag
} from "element-plus";
import { AlertTriangle, Clock3, Download, MessageSquare, Plus, RefreshCw, Sparkles } from "@lucide/vue";
import type { CollectJob, ReviewSentiment, ReviewVocLevel, ReviewVocSummary } from "@amazon-monitor/shared";
import { useReviewVocStore } from "../stores/reviewVoc";
import { isAiDataFreshnessSafe } from "../utils/ai-data-freshness";
import { summarizeCollectorError } from "../utils/collector-error-display";
import { snapshotDataSourceLabel, snapshotSyncStatusLabel } from "../utils/snapshotProvenance";
import AgentActionTaskButton from "./AgentActionTaskButton.vue";
import AgentDataFreshness from "./ai-agents/AgentDataFreshness.vue";
import ReviewVocArtifactPanel from "./review-voc/ReviewVocArtifactPanel.vue";

const props = defineProps<{ date: string }>();

const store = useReviewVocStore();
const {
  summaries,
  selectedProductId,
  selectedSummary,
  aiAnalysis,
  collectJob,
  loading,
  saving,
  analyzing,
  collecting,
  syncLoading,
  error,
  query,
  pageSize,
  hasMore,
  currentPage
} = storeToRefs(store);

const reviewDialogOpen = ref(false);
const reviewForm = reactive({
  productId: null as number | null,
  reviewDate: props.date,
  externalReviewId: "",
  rating: 3,
  title: "",
  body: "",
  reviewerName: "",
  variant: "",
  sentiment: "" as ReviewSentiment | "",
  topics: ""
});

const pageTotal = computed(() => {
  const loaded = (currentPage.value - 1) * pageSize.value + summaries.value.length;
  return hasMore.value ? loaded + 1 : loaded;
});

const syncNotice = computed(() => describeCollectJob(collectJob.value, selectedSummary.value));

watch(() => props.date, async (date) => {
  reviewForm.reviewDate = date;
  await store.fetchSummaries(date, 1);
});

onMounted(async () => {
  await store.fetchSummaries(props.date, 1);
});

function selectSummary(summary: ReviewVocSummary): void {
  store.selectProduct(summary.productId);
}

function openReviewDialog(summary?: ReviewVocSummary): void {
  const target = summary ?? selectedSummary.value;
  reviewForm.productId = target?.productId ?? null;
  reviewForm.reviewDate = props.date;
  reviewForm.externalReviewId = "";
  reviewForm.rating = 3;
  reviewForm.title = "";
  reviewForm.body = "";
  reviewForm.reviewerName = "";
  reviewForm.variant = "";
  reviewForm.sentiment = "";
  reviewForm.topics = "";
  reviewDialogOpen.value = true;
}

async function submitReview(): Promise<void> {
  if (reviewForm.productId === null || !reviewForm.title.trim() || !reviewForm.body.trim()) {
    ElMessage.warning("请选择 SKU，并填写标题和正文。");
    return;
  }
  try {
    await store.saveReview(reviewForm.productId, {
      reviewDate: reviewForm.reviewDate,
      externalReviewId: emptyToNull(reviewForm.externalReviewId),
      rating: reviewForm.rating,
      title: reviewForm.title.trim(),
      body: reviewForm.body.trim(),
      reviewerName: emptyToNull(reviewForm.reviewerName),
      variant: emptyToNull(reviewForm.variant),
      sentiment: reviewForm.sentiment || null,
      topics: splitTopics(reviewForm.topics),
      verifiedPurchase: true,
      syncStatus: "manual",
      dataSource: "manual"
    }, props.date);
    reviewDialogOpen.value = false;
    ElMessage.success("Review 证据已保存。");
  } catch (err) {
    ElMessage.error((err as Error).message);
  }
}

async function analyzeReviewVoc(): Promise<void> {
  if (analyzing.value) return;
  try {
    await store.analyzeSelected(props.date);
    if (aiAnalysis.value) ElMessage.success("Review VOC 分析已生成。");
  } catch (err) {
    ElMessage.error((err as Error).message);
  }
}

async function collectReviews(forceRefresh = false): Promise<void> {
  if (collecting.value || !selectedSummary.value) return;
  try {
    await store.collectSelected(props.date, forceRefresh);
    ElMessage.success(forceRefresh ? "已强制排队采集该 SKU 的 Review。" : "已排队采集该 SKU 的 Review。");
  } catch (err) {
    ElMessage.error((err as Error).message);
  }
}

async function searchSummaries(): Promise<void> {
  await store.search(props.date);
}

function levelType(level: ReviewVocLevel): "success" | "warning" | "danger" {
  if (level === "healthy") return "success";
  if (level === "watch") return "warning";
  return "danger";
}

function levelLabel(level: ReviewVocLevel): string {
  if (level === "risk") return "风险";
  if (level === "watch") return "关注";
  return "健康";
}

function formatRating(value: number | null): string {
  return value === null ? "-" : value.toFixed(1);
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function splitTopics(value: string): string[] {
  return value.split(/\r?\n|,/).map((item) => item.trim()).filter(Boolean);
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function formatSyncedAt(value: string | null): string {
  if (!value) return "暂无同步时间";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 16).replace("T", " ");
  return parsed.toLocaleString("zh-CN", { hour12: false });
}

function describeCollectJob(job: CollectJob | null, summary: ReviewVocSummary | null): {
  tone: "neutral" | "danger" | "warning";
  title: string;
  detail: string;
} | null {
  if (!summary) return null;
  const freshness = summary.freshness;
  const synced = `证据同步 ${formatSyncedAt(freshness.lastSyncedAt)}`;
  const source = `${snapshotDataSourceLabel(freshness.dataSource)} · ${snapshotSyncStatusLabel(freshness.syncStatus)}`;
  if (!job) {
    return {
      tone: freshness.syncStatus === "failed" ? "danger" : "neutral",
      title: freshness.syncStatus === "failed" ? "Review 证据同步失败" : "尚无 Review 采集任务",
      detail: [source, synced, summarizeCollectorError(freshness.syncError)].filter(Boolean).join(" · ")
    };
  }
  const retryAt = job.nextAttemptAt ? new Date(job.nextAttemptAt).getTime() : Number.NaN;
  const coolingDown = job.status === "failed" && Number.isFinite(retryAt) && retryAt > Date.now();
  if (coolingDown) {
    return {
      tone: "warning",
      title: `采集冷却中，${formatSyncedAt(job.nextAttemptAt)} 后可再试`,
      detail: [source, synced, summarizeCollectorError(job.errorMessage)].filter(Boolean).join(" · ")
    };
  }
  if (job.status === "failed") {
    return {
      tone: "danger",
      title: "最近采集失败",
      detail: [source, synced, summarizeCollectorError(job.errorMessage) || "采集失败"].join(" · ")
    };
  }
  if (job.status === "pending" || job.status === "processing") {
    return {
      tone: "neutral",
      title: job.status === "processing" ? "正在采集 Review" : "采集已排队",
      detail: [source, synced, job.nextAttemptAt ? `预计 ${formatSyncedAt(job.nextAttemptAt)} 开始` : null].filter(Boolean).join(" · ")
    };
  }
  return {
    tone: "neutral",
    title: `最近采集完成 · ${formatSyncedAt(job.completedAt)}`,
    detail: [source, synced].join(" · ")
  };
}
</script>

<template>
  <section class="view review-voc-view">
    <header class="review-voc-toolbar panel">
      <div>
        <p class="eyebrow">Review VOC</p>
        <h2>Review / Q&A 声音诊断</h2>
      </div>
      <div class="review-voc-toolbar__actions">
        <ElInput
          v-model="query"
          clearable
          placeholder="搜索 SKU / ASIN / 品牌 / 评论"
          style="width: 280px"
          @keyup.enter="searchSummaries"
          @clear="searchSummaries"
        />
        <ElButton :loading="loading" @click="store.fetchSummaries(props.date, currentPage)">
          <template #icon><RefreshCw :size="14" /></template>
          刷新
        </ElButton>
        <ElButton type="primary" :disabled="summaries.length === 0" @click="openReviewDialog()">
          <template #icon><Plus :size="14" /></template>
          录入 Review
        </ElButton>
      </div>
    </header>

    <div class="metrics review-voc-metrics">
      <article class="metric">
        <span>本页 SKU</span>
        <strong>{{ summaries.length }}</strong>
      </article>
      <article class="metric hot">
        <span>风险 SKU</span>
        <strong>{{ summaries.filter((item) => item.level === "risk").length }}</strong>
      </article>
      <article class="metric">
        <span>差评数</span>
        <strong>{{ summaries.reduce((sum, item) => sum + item.negativeCount, 0) }}</strong>
      </article>
      <article class="metric review-metric">
        <span>平均评分</span>
        <strong>{{ formatRating(selectedSummary?.averageRating ?? null) }}</strong>
      </article>
    </div>

    <div class="review-voc-layout">
      <section class="panel review-voc-list-panel">
        <div class="panel-head">
          <div>
            <h2>SKU VOC 队列</h2>
            <span>近 {{ selectedSummary?.windowDays ?? 30 }} 天（截至 {{ props.date }}）</span>
          </div>
        </div>

        <div v-if="loading && summaries.length === 0" class="empty-state compact-empty">
          <RefreshCw :size="22" class="spinning" />
          <p>正在加载 Review VOC 数据…</p>
        </div>

        <div v-else-if="error && summaries.length === 0" class="empty-state review-voc-state review-voc-state--danger">
          <AlertTriangle :size="28" />
          <p>Review VOC 加载失败</p>
          <small>{{ error }}</small>
          <ElButton size="small" @click="store.fetchSummaries(props.date, currentPage)">重试</ElButton>
        </div>

        <div v-else-if="summaries.length === 0" class="empty-state">
          <MessageSquare :size="28" />
          <p>{{ query.trim() ? "没有匹配的 SKU 或评论。" : "未找到自营 SKU。请先创建自营 SKU 再导入 Review 证据。" }}</p>
        </div>

        <template v-else>
          <p v-if="error" class="review-voc-error">{{ error }}</p>
          <div class="table-wrap compact-scroll review-voc-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Review 数</th>
                  <th>差评</th>
                  <th>评分</th>
                  <th>状态</th>
                  <th>首要问题</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="summary in summaries"
                  :key="summary.productId"
                  :class="{ selected: selectedProductId === summary.productId }"
                  @click="selectSummary(summary)"
                >
                  <td class="review-voc-product-cell">
                    <strong>{{ summary.sku }}</strong>
                    <span>{{ summary.asin }} · {{ summary.brand || "未知品牌" }}</span>
                    <small>{{ summary.productTitle }}</small>
                  </td>
                  <td>{{ summary.reviewCount }}</td>
                  <td><strong>{{ summary.negativeCount }}</strong> <small>{{ formatPercent(summary.negativeRate) }}</small></td>
                  <td>{{ formatRating(summary.averageRating) }}</td>
                  <td><ElTag :type="levelType(summary.level)" size="small">{{ levelLabel(summary.level) }}</ElTag></td>
                  <td>
                    <strong>{{ summary.issues[0]?.label ?? "平稳" }}</strong>
                    <small>{{ summary.issues[0]?.priority ?? "P2" }}</small>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <footer class="review-voc-pagination">
            <span>第 {{ currentPage }} 页 · 本页 {{ summaries.length }} 条</span>
            <ElPagination
              size="small"
              background
              layout="prev, pager, next"
              :current-page="currentPage"
              :page-size="pageSize"
              :total="pageTotal"
              :disabled="loading"
              @current-change="store.goToPage(props.date, $event)"
            />
          </footer>
        </template>
      </section>

      <aside class="panel review-voc-detail-panel">
        <div v-if="!selectedSummary" class="empty-state">
          <MessageSquare :size="28" />
          <p>{{ loading ? "正在加载 SKU…" : "选择一个 SKU 查看 VOC 主题。" }}</p>
        </div>
        <template v-else>
          <div class="panel-head">
            <div>
              <h2>{{ selectedSummary.sku }}</h2>
              <span>{{ selectedSummary.asin }} · {{ selectedSummary.reviewCount }} 条 Review</span>
            </div>
            <div class="review-voc-detail-actions">
              <ElButton size="small" :loading="collecting" :disabled="syncLoading" @click="collectReviews(false)">
                <template #icon><Download :size="12" /></template>
                采集 Review
              </ElButton>
              <ElButton size="small" :disabled="collecting" @click="collectReviews(true)">
                强制刷新
              </ElButton>
              <ElButton size="small" @click="openReviewDialog(selectedSummary)">
                <template #icon><Plus :size="12" /></template>
                录入 Review
              </ElButton>
              <ElButton size="small" type="primary" :loading="analyzing" :disabled="analyzing" @click="analyzeReviewVoc">
                <template #icon><Sparkles :size="12" /></template>
                分析
              </ElButton>
            </div>
          </div>

          <section v-if="syncLoading && !syncNotice" class="review-voc-sync review-voc-sync--neutral">
            <Clock3 :size="14" />
            <div>
              <strong>正在读取采集状态…</strong>
            </div>
          </section>
          <section v-else-if="syncNotice" class="review-voc-sync" :class="`review-voc-sync--${syncNotice.tone}`">
            <AlertTriangle v-if="syncNotice.tone !== 'neutral'" :size="14" />
            <Clock3 v-else :size="14" />
            <div>
              <strong>{{ syncNotice.title }}</strong>
              <small>{{ syncNotice.detail }}</small>
            </div>
          </section>
          <section class="review-voc-topic-grid">
            <article v-for="topic in selectedSummary.topTopics" :key="topic.topic">
              <strong>{{ topic.topic }}</strong>
              <span>差评 {{ topic.negativeCount }} 条 / 提及 {{ topic.mentionCount }} 次</span>
            </article>
            <article v-if="selectedSummary.topTopics.length === 0">
              <strong>无主题</strong>
              <span>导入 Review 文本以生成 VOC 聚类。</span>
            </article>
          </section>

          <section class="review-voc-section">
            <h3>问题</h3>
            <div v-if="selectedSummary.issues.length === 0" class="review-voc-ok">当前窗口内没有集中的差评主题。</div>
            <article v-for="issue in selectedSummary.issues" :key="issue.type" class="review-voc-issue">
              <ElTag :type="issue.priority === 'P0' ? 'danger' : 'warning'" size="small">{{ issue.priority }}</ElTag>
              <div>
                <strong>{{ issue.label }}</strong>
                <p>{{ issue.message }}</p>
                <small>{{ issue.suggestion }}</small>
              </div>
            </article>
          </section>

          <section class="review-voc-section">
            <h3>最近 Review</h3>
            <article v-for="review in selectedSummary.recentReviews" :key="review.id" class="review-voc-review">
              <strong>{{ review.rating }}★ · {{ review.title }}</strong>
              <p>{{ review.body }}</p>
              <small>{{ review.reviewDate }} · {{ review.sentiment }} · {{ review.topics.join(", ") || "无主题" }}</small>
            </article>
            <div v-if="selectedSummary.recentReviews.length === 0" class="review-voc-ok">暂无 Review 样本。</div>
          </section>

          <section v-if="aiAnalysis" class="review-voc-section agent-output">
            <h3>Review VOC Agent</h3>
            <AgentDataFreshness
              v-if="aiAnalysis.output.dataFreshness"
              :freshness="aiAnalysis.output.dataFreshness"
            />
            <strong>{{ aiAnalysis.output.summary }}</strong>
            <p>{{ aiAnalysis.output.impact }}</p>
            <ReviewVocArtifactPanel
              v-if="aiAnalysis.output.artifacts?.reviewVoc && isAiDataFreshnessSafe(aiAnalysis.output.dataFreshness)"
              :artifact="aiAnalysis.output.artifacts.reviewVoc"
            />
            <p v-else-if="aiAnalysis.output.artifacts?.reviewVoc">
              证据刷新完成后再显示可复制的 VOC 行动包。
            </p>
            <ol>
              <li v-for="action in aiAnalysis.output.recommended_actions" :key="action.action">
                <span>{{ action.priority }}</span>
                <div>
                  <strong>{{ action.action }}</strong>
                  <small>{{ action.reason }}</small>
                  <AgentActionTaskButton
                    :run-id="aiAnalysis.run.id"
                    agent-type="review_voc"
                    :output="aiAnalysis.output"
                    :action="action"
                    :related-asin="selectedSummary.asin"
                    :related-brand="selectedSummary.brand"
                  />
                </div>
              </li>
            </ol>
          </section>
        </template>
      </aside>
    </div>

    <ElDialog v-model="reviewDialogOpen" title="Review 证据" width="720px">
      <div class="review-voc-form">
        <ElSelect v-model="reviewForm.productId" filterable placeholder="选择 SKU" class="wide">
          <ElOption
            v-for="summary in summaries"
            :key="summary.productId"
            :label="`${summary.sku} · ${summary.asin}`"
            :value="summary.productId"
          />
        </ElSelect>
        <ElInput v-model="reviewForm.reviewDate" placeholder="Review 日期" />
        <ElInputNumber v-model="reviewForm.rating" :min="1" :max="5" :step="0.5" placeholder="评分" />
        <ElSelect v-model="reviewForm.sentiment" clearable placeholder="情感倾向">
          <ElOption label="正面" value="positive" />
          <ElOption label="中性" value="neutral" />
          <ElOption label="负面" value="negative" />
        </ElSelect>
        <ElInput v-model="reviewForm.externalReviewId" placeholder="外部 Review ID" />
        <ElInput v-model="reviewForm.reviewerName" placeholder="评论者" />
        <ElInput v-model="reviewForm.variant" placeholder="变体" />
        <ElInput v-model="reviewForm.topics" placeholder="主题（逗号分隔）" />
        <ElInput v-model="reviewForm.title" class="wide" placeholder="Review 标题" />
        <ElInput v-model="reviewForm.body" class="wide" type="textarea" :rows="5" placeholder="Review 正文" />
      </div>
      <template #footer>
        <ElButton @click="reviewDialogOpen = false">取消</ElButton>
        <ElButton type="primary" :loading="saving" @click="submitReview">保存 Review</ElButton>
      </template>
    </ElDialog>
  </section>
</template>

<style scoped src="../styles/review-voc.css"></style>
