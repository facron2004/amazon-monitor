<script setup lang="ts">
import { storeToRefs } from "pinia";
import { useReviewDocumentsStore } from "../../stores/reviewDocuments";
const store = useReviewDocumentsStore();
const { sourceType, sourceReference, authorizationReference, format, importText, marketplace, asin, query, queryVector, from, to,
  result, importing, searching, error, importResult } = storeToRefs(store);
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
      <button type="button" :disabled="importing || !importText.trim()" @click="store.importDocuments()">{{ importing ? '导入中…' : '导入并更新索引' }}</button>
      <p v-if="importResult" role="status">{{ importResult }}</p>
    </details>
    <label>站点 <input v-model="marketplace" /></label>
    <label>ASIN <input v-model="asin" maxlength="10" /></label>
    <label>评论起止日期 <input v-model="from" type="date" /><input v-model="to" type="date" /></label>
    <label>检索问题 <input v-model="query" /></label>
    <details><summary>查询向量（可选）</summary><p>提供与文档相同模型、维度的向量后执行混合检索；留空时使用全文检索。</p><textarea v-model="queryVector" rows="3" aria-label="查询向量 JSON" /></details>
    <button type="button" :disabled="searching || !query.trim()" @click="store.search()">{{ searching ? '检索中…' : '检索原文' }}</button>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="result">
      <p>检索方式：{{ result.mode }} · {{ result.hits.length }} 条</p>
      <button v-if="result.hits.length" type="button" @click="store.research()">用当前问题研究评论</button>
      <p v-for="warning in result.warnings" :key="warning">{{ warning }}</p>
      <article v-for="hit in result.hits" :key="hit.document.id">
        <strong>{{ hit.document.sourceType === 'synthetic' ? '[合成数据] ' : '' }}{{ hit.document.title }}</strong>
        <small>{{ hit.document.asin }} · {{ hit.document.documentType }} · {{ hit.document.reviewedAt }}</small>
        <p>{{ hit.document.content }}</p>
        <small>来源：{{ hit.document.sourceReference }} · 原文 ID {{ hit.document.externalId }}</small>
      </article>
    </template>
  </details>
</template>

<style scoped>
.review-workbench { border-block: 1px solid var(--border-color, #ddd); padding: 12px 0; font-size: 12px; }
summary { cursor: pointer; }
label { display: grid; gap: 4px; margin: 8px 0; }
input, textarea, select { box-sizing: border-box; width: 100%; padding: 6px; color: inherit; background: transparent; border: 1px solid var(--border-color, #ccc); border-radius: 4px; }
button { margin: 6px 4px 6px 0; cursor: pointer; }
article { padding-block: 10px; border-top: 1px solid var(--border-color, #ddd); }
small { display: block; overflow-wrap: anywhere; }
p { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
