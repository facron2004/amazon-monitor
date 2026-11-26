<script setup lang="ts">
import { storeToRefs } from "pinia";
import { useReviewDocumentsStore } from "../../stores/reviewDocuments";
import { useReviewInsightsStore } from "../../stores/reviewInsights";
import { useWriteAccess } from "../../composables/useWriteAccess";
import ReviewInsightPanel from "./ReviewInsightPanel.vue";
import ReviewIndexingPanel from "./ReviewIndexingPanel.vue";
const store = useReviewDocumentsStore();
const insights = useReviewInsightsStore();
const { canWrite } = useWriteAccess("manage_data_sources");
const { sourceType, sourceReference, authorizationReference, format, importText, marketplace, asin, query, queryVector, from, to,
  result, importing, searching, error, importResult, indexingNotice, coverage, coverageLoading, coverageError } = storeToRefs(store);
const datasetNames = { keyword_snapshot: "关键词快照", category_snapshot: "类目快照", review: "评论原文", qa: "问答原文" };
const freshnessNames = { fresh: "新鲜", stale: "陈旧", unknown: "未知" };
</script>

<template>
  <details class="review-workbench">
    <summary>评论 / QA 证据工作台</summary>
    <p>导入有来源的原文后检索。合成样例仅用于开发验收。</p>
    <label>数据来源 <select v-model="sourceType"><option value="synthetic">合成数据</option><option value="authorized_import">已授权导入</option></select></label>
    <label>来源标识 <input v-model="sourceReference" /></label>
    <label v-if="sourceType === 'authorized_import'">授权依据 <input v-model="authorizationReference" placeholder="授权记录或许可说明（必填）" /></label>
    <details>
      <summary>导入 JSON / CSV（每批最多 100 条）</summary>
      <button type="button" @click="store.loadSample()">填入合成样例</button>
      <select v-model="format" aria-label="导入格式"><option value="json">JSON</option><option value="csv">CSV</option></select>
      <textarea v-model="importText" rows="9" aria-label="评论导入内容" placeholder="JSON 文档数组，或包含字段名的 CSV" />
      <button type="button" :disabled="importing || !importText.trim() || (sourceType === 'authorized_import' && !authorizationReference.trim())" @click="store.importDocuments()">{{ importing ? '导入中…' : '导入并更新索引' }}</button>
      <p v-if="importing" role="status">正在导入，完成前不会刷新检索结果。</p>
      <p v-if="sourceType === 'authorized_import' && !authorizationReference.trim()">已授权导入必须填写授权依据后才能提交。</p>
      <p v-if="importResult" role="status">{{ importResult }}</p>
      <p v-if="indexingNotice" role="status">{{ indexingNotice }}</p>
    </details>
    <label>站点 <input v-model="marketplace" /></label>
    <label>ASIN <input v-model="asin" maxlength="10" /></label>
    <label>评论起止日期 <input v-model="from" type="date" /><input v-model="to" type="date" /></label>
    <details>
      <summary>数据覆盖与新鲜度</summary>
      <p>按当前站点、ASIN 和来源查询；日期留空时统计最近 30 个 UTC 业务日。</p>
      <button type="button" :disabled="coverageLoading" @click="store.loadCoverage()">{{ coverageLoading ? '查询中…' : '查询数据覆盖' }}</button>
      <p v-if="coverageLoading" role="status">正在查询覆盖，完成前保留上一页或显示为空。</p>
      <p v-if="coverageError" role="alert">{{ coverageError }}</p>
      <template v-if="coverage">
        <p role="status">评论研究状态：{{ coverage.reviewReadiness }} · {{ coverage.scope.reviewSourceType === 'synthetic' ? 'SYNTHETIC 合成数据' : '授权导入（依据待人工核实）' }}</p>
        <p>统计区间：{{ coverage.scope.from }} 至 {{ coverage.scope.to }} · 数据检查时间：{{ coverage.checkedAt }}</p>
        <ul><li v-for="total in coverage.totals" :key="total.dataset">{{ datasetNames[total.dataset] }}：窗口内 {{ total.recordCount }} 条 / 范围内历史 {{ total.totalRecordCount }} 条 · {{ total.status }}</li></ul>
        <details><summary>覆盖说明与限制</summary><p v-for="gap in coverage.dataGaps" :key="gap">{{ gap }}</p></details>
        <article v-for="(group, index) in coverage.groups" :key="index">
          <strong>{{ datasetNames[group.dataset] }} · {{ group.asin }} · {{ group.marketplace }}</strong>
          <small>来源：{{ group.sourceType === 'synthetic' ? '[合成数据] ' : '' }}{{ group.dataSource }} · {{ group.categoryName ?? '未关联类目' }}</small>
          <small>索引新鲜度：{{ freshnessNames[group.indexFreshness.status] }} · 最新入库：{{ group.latestImportedAt ?? '未知' }}</small>
          <small>历史业务日期：{{ group.firstBusinessDate ?? '未知' }} 至 {{ group.lastBusinessDate ?? '未知' }}</small>
          <small>窗口内 {{ group.recordCount }} 条 · 有记录日期 {{ group.daysWithRecords }}/{{ group.businessCoverage.requestedDays ?? '未知' }} 天 · 完整性未知（unknown，缺少完整采样证明） · 趋势无法判断（unknown，不能解释为持平或为零）</small>
          <small>重复记录 {{ group.duplicateCount }} · 重复比例 {{ group.duplicateRatio === null ? '未知（空分母）' : `${(group.duplicateRatio * 100).toFixed(1)}%` }} · 缺授权依据 {{ group.authorizationMissingCount }} 条</small>
        </article>
        <p v-if="!coverage.totalGroups">当前范围没有归档记录；不能解释为零投诉。</p>
        <p>分组明细 {{ (coverage.scope.offset ?? 0) + (coverage.groups.length ? 1 : 0) }}–{{ (coverage.scope.offset ?? 0) + coverage.groups.length }} / {{ coverage.totalGroups }}</p>
        <button type="button" :disabled="coverageLoading || !(coverage.scope.offset ?? 0)" @click="store.loadCoverage((coverage.scope.offset ?? 0) - 25)">上一页</button>
        <button type="button" :disabled="coverageLoading || (coverage.scope.offset ?? 0) + coverage.groups.length >= coverage.totalGroups" @click="store.loadCoverage((coverage.scope.offset ?? 0) + 25)">下一页</button>
        <p>采集日志按组织与站点汇总，不受当前 ASIN 过滤。</p>
        <p v-if="!coverage.collections.length">该运行日期窗口无采集日志，成功率未知。</p>
        <small v-for="(run, index) in coverage.collections" :key="index">{{ run.taskType }} · {{ run.status }} · {{ run.attemptCount }} 次 · {{ run.recordCount }} 条 · 失败原因 {{ run.failureReason ?? '未记录' }}</small>
      </template>
    </details>
    <ReviewInsightPanel />
    <ReviewIndexingPanel />
    <label>检索问题 <input v-model="query" /></label>
    <details><summary>查询向量（可选）</summary><p>留空时尝试已启用服务的自动向量；不可用则回退全文检索。也可手工提供与导入向量匹配的模型和维度。</p><textarea v-model="queryVector" rows="3" aria-label="查询向量 JSON" /></details>
    <button type="button" :disabled="searching || !query.trim()" @click="store.search()">{{ searching ? '检索中…' : '检索原文' }}</button>
    <p v-if="searching" role="status">正在检索原文，完成前不显示上一次结果。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="result">
      <p>检索方式：{{ result.mode }} · 本页 {{ result.hits.length }} 条（接口默认最多 10 条，不能翻页；结果被截断时请缩小站点、ASIN 或日期）</p>
      <p v-if="result.candidateTruncated" role="status">语义候选已达到 1000 条上限，当前结果不是该范围的完整召回。</p>
      <p v-if="!result.hits.length" role="status">没有命中原文。这不表示该范围内没有投诉或问题。</p>
      <small v-if="result.embedding">查询向量：{{ result.embedding.origin }}{{ result.embedding.profile ? ` · ${result.embedding.profile.model}` : '' }}</small>
      <button v-if="result.hits.length" type="button" @click="store.research()">用当前问题研究评论</button>
      <p v-for="warning in result.warnings" :key="warning">{{ warning }}</p>
      <article v-for="hit in result.hits" :key="hit.document.id">
        <strong>{{ hit.document.sourceType === 'synthetic' ? '[合成数据] ' : '' }}{{ hit.document.title }}</strong>
        <small>{{ hit.document.asin }} · {{ hit.document.documentType }} · {{ hit.document.reviewedAt }}</small>
        <details class="long-text"><summary>展开原文</summary><p>{{ hit.document.content }}</p></details>
        <details v-if="hit.matchedChunk"><summary>语义命中的原文片段</summary><blockquote><span class="clamp">{{ hit.matchedChunk.text }}</span></blockquote><small>原文位置 {{ hit.matchedChunk.startOffset }}–{{ hit.matchedChunk.endOffset }}</small></details>
        <small>来源：{{ hit.document.sourceReference }} · 原文 ID {{ hit.document.externalId }}</small>
        <button v-if="canWrite" type="button" @click="insights.beginManualAnnotation(hit.document)">人工标注此原文</button>
      </article>
    </template>
  </details>
</template>

<style scoped>
.review-workbench {
  border-bottom: 1px solid var(--border-color);
  font-size: 12px;
  padding: 0 18px 14px;
}
summary { cursor: pointer; }
.review-workbench > summary {
  color: var(--apple-label);
  font-size: 12px;
  font-weight: 650;
  letter-spacing: -0.01em;
  padding: 12px 0;
}
.review-workbench > summary::marker { color: var(--apple-label-tertiary); font-size: 10px; }
.review-workbench > p { color: var(--apple-label-secondary); margin: 0 0 4px; }
label { display: grid; gap: 5px; margin: 10px 0; }
input, textarea, select { box-sizing: border-box; width: 100%; padding: 6px; color: inherit; background: transparent; border: 1px solid var(--border-color); border-radius: 4px; }
button { margin: 6px 4px 6px 0; cursor: pointer; }
article { padding-block: 10px; border-top: 1px solid var(--border-color); }
small { display: block; overflow-wrap: anywhere; }
p { white-space: pre-wrap; overflow-wrap: anywhere; }
.clamp { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
</style>
