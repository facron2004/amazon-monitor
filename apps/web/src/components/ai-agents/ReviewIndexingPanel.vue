<script setup lang="ts">
import { onUnmounted } from "vue";
import { storeToRefs } from "pinia";
import type { ReviewEmbeddingIndexState } from "@amazon-monitor/shared";
import { useReviewIndexingStore } from "../../stores/reviewIndexing";
import { useWriteAccess } from "../../composables/useWriteAccess";
const store = useReviewIndexingStore();
const { status, loading, indexing, error, message } = storeToRefs(store);
const { canWrite } = useWriteAccess("manage_data_sources");
const stateNames: Record<ReviewEmbeddingIndexState, string> = { missing: "未生成", stale: "原文已更新", processing: "处理中", indexed: "已索引", failed: "失败", blocked: "缺授权依据" };
function toggle(event: Event): void { if (event.target instanceof HTMLDetailsElement) store.setOpen(event.target.open); }
function sameDayCount(row: NonNullable<typeof status.value>["documents"][number]): number {
  return status.value?.documents.filter((item) => item.reviewedAt === row.reviewedAt && item.marketplace === row.marketplace
    && item.asin === row.asin && item.sourceType === row.sourceType).length ?? 0;
}
onUnmounted(() => store.setOpen(false));
</script>

<template>
  <details class="review-indexing" @toggle="toggle">
    <summary>语义索引与调用记录</summary>
    <p>按当前站点、ASIN、来源和日期查询。已启用的连接会在导入后后台生成向量；全文索引可立即使用。</p>
    <button type="button" :disabled="loading || indexing" @click="store.loadStatus(status?.offset ?? 0)">{{ loading ? '查询中…' : '查询语义索引状态' }}</button>
    <p v-if="loading" role="status">正在读取索引状态。</p>
    <button v-if="canWrite" type="button" :disabled="indexing || !status?.available" @click="store.startIndexing()">{{ indexing ? '提交中…' : '生成 / 重试本页语义索引' }}</button>
    <p v-if="error" role="alert">{{ error }}</p><p v-if="message" role="status">{{ message }}</p>
    <template v-if="status">
      <p v-if="!status.available" role="status">自动 Embedding 未启用或配置不可用（{{ status.unavailableReason }}）；覆盖状态未知。可继续全文检索或使用手工提供的向量。</p>
      <template v-else>
        <p role="status">{{ status.sourceType === 'synthetic' ? 'SYNTHETIC 合成数据 · ' : '授权导入 · ' }}模型 {{ status.profile?.model }} · {{ status.profile?.dimension }} 维</p>
        <p>当前范围 {{ status.totalDocuments }} 条原文，已索引 {{ status.totals?.indexed }}，处理中 {{ status.totals?.processing }}，失败 {{ status.totals?.failed }}，待更新 {{ status.totals?.stale }}。</p>
        <p v-if="!status.documents.length" role="status">当前页没有原文。这不表示索引已完成或该范围没有评论。</p>
        <article v-for="row in status.documents" :key="row.documentId">
          <strong>{{ row.asin }} · {{ row.documentType }} · {{ row.reviewedAt }}</strong>
          <small>原文 #{{ row.documentId }} · {{ stateNames[row.state] }} · {{ row.chunkCount }} 个分片</small>
          <small v-if="row.errorCode">原因：{{ row.errorCode }}；失败请求的费用可能未知，重试前请核对调用记录。</small>
          <button v-if="canWrite && row.state === 'failed'" type="button" :disabled="indexing || loading || sameDayCount(row) !== 1" @click="store.startIndexing(row.documentId)">重试此条</button>
          <small v-if="canWrite && row.state === 'failed' && sameDayCount(row) !== 1">同一天还有其他原文，单条重试会连带处理；请使用上方的本页重试。</small>
        </article>
        <p>明细 {{ (status.offset + (status.documents.length ? 1 : 0)) }}–{{ status.offset + status.documents.length }} / {{ status.totalDocuments }}</p>
        <button type="button" :disabled="loading || indexing || status.offset === 0" @click="store.loadStatus(status.offset - 25)">索引上一页</button>
        <button type="button" :disabled="loading || indexing || status.offset + status.documents.length >= (status.totalDocuments ?? 0)" @click="store.loadStatus(status.offset + 25)">索引下一页</button>
        <details><summary>当前组织与来源的最近调用</summary>
          <p>以下记录按当前连接显示，不按 ASIN 或评论日期过滤。费用为显式费率估算，不能当作供应商账单。</p>
          <p v-if="!status.recentCalls.length">暂无调用记录，用量和费用未知。</p>
          <article v-for="call in status.recentCalls" :key="call.id">
            <small>{{ call.startedAt }} · {{ call.purpose === 'query' ? '查询向量' : '原文向量' }} · {{ call.status }} · 第 {{ call.attempt }} 次尝试</small>
            <small>输入 Token {{ call.inputTokens ?? '未知' }} · 费用 {{ call.estimatedCostUsd === null ? '未知' : `$${call.estimatedCostUsd}` }}</small>
          </article>
        </details>
      </template>
    </template>
  </details>
</template>

<style scoped>
.review-indexing { margin: 10px 0; }
summary { cursor: pointer; }
button { margin: 6px 4px 6px 0; cursor: pointer; }
article { padding-block: 8px; border-top: 1px solid var(--border-color); }
small { display: block; overflow-wrap: anywhere; }
p { overflow-wrap: anywhere; }
</style>
