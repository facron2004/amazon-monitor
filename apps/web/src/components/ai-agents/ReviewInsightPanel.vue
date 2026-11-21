<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { reviewIssueCodes, type ReviewIssueCode } from "@amazon-monitor/shared";
import { useReviewInsightsStore } from "../../stores/reviewInsights";
import { useWriteAccess } from "../../composables/useWriteAccess";

const store = useReviewInsightsStore();
const { result, analyzing, error, comparisonFrom, comparisonTo, maxRating, selectedAnnotation, evidenceLoading,
  manualDocument, manualIssue, manualPolarity, manualQuote, saving, saveMessage } = storeToRefs(store);
const { canWrite } = useWriteAccess("manage_data_sources");
const labels: Record<ReviewIssueCode, string> = { water_leak: "漏水", noise: "噪音", ice_quality: "冰质", cleaning: "清洁", durability: "耐用性", shipping: "运输", setup: "安装设置", other: "其他" };
const findings = computed(() => [
  { kind: "review", label: "Review 投诉标签", issues: result.value?.issues.filter((row) => row.current.matchedDocumentCount || row.previous.matchedDocumentCount) ?? [] },
  { kind: "qa", label: "QA 问题提及（不作为差评）", issues: result.value?.qaIssues.filter((row) => row.current.matchedDocumentCount || row.previous.matchedDocumentCount) ?? [] },
]);
const share = (matched: number, eligible: number, value: number | null) => value === null
  ? `未知（${matched}/${eligible}，分母为 0，不能当作 0%）` : `${(value * 100).toFixed(1)}%（${matched}/${eligible}）`;
const trends: Record<"up" | "down" | "flat" | "unknown", string> = {
  up: "样本内上升", down: "样本内下降", flat: "样本内持平", unknown: "无法判断涨跌",
};
const analysisNames: Record<"complete" | "partial" | "insufficient_evidence", string> = {
  complete: "完整", partial: "部分样本", insufficient_evidence: "证据不足",
};
const labelingNames: Record<"rule" | "model" | "mixed", string> = { rule: "规则基线", model: "模型", mixed: "规则与模型" };
const modelNames: Record<"not_configured" | "not_used" | "used" | "fallback", string> = {
  not_configured: "未配置", not_used: "未使用", used: "已使用", fallback: "已回退规则",
};
</script>

<template>
  <details class="review-insights" :open="manualDocument !== null || selectedAnnotation !== null">
    <summary>VOC 问题与时间比较</summary>
    <p>沿用当前站点、ASIN、来源和评论日期。日期留空时分析最近 7 个 UTC 业务日，与前 7 日比较。</p>
    <label>Review 最高星级 <select v-model="maxRating"><option :value="null">不限星级</option><option v-for="rating in 5" :key="rating" :value="rating">{{ rating }} 星及以下</option></select></label>
    <label>比较期开始（可选）<input v-model="comparisonFrom" type="date" /></label>
    <label>比较期结束（可选）<input v-model="comparisonTo" type="date" /></label>
    <button type="button" :disabled="analyzing || !canWrite" @click="store.analyze()">{{ analyzing ? '分析中…' : '分析并保存问题标签' }}</button>
    <p v-if="analyzing" role="status">正在分析并保存问题标签，完成前不显示上一份结果。</p>
    <p v-if="!canWrite">生成与纠正标签需要数据管理权限；已有原文证据保持可读。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="saveMessage" role="status">{{ saveMessage }}</p>
    <template v-if="result">
      <p role="status">VOC 分析：{{ analysisNames[result.analysisStatus] }} · {{ result.sourceType === 'synthetic' ? 'SYNTHETIC 合成数据' : '授权导入样本' }}</p>
      <button type="button" @click="store.investigateWithAgent()">交由 Agent 结合 VOC 调查</button>
      <p>方法：{{ labelingNames[result.labeling.method] }} · 模型状态：{{ modelNames[result.labeling.modelStatus] }} · 核对时间：{{ result.generatedAt }}</p>
      <p>本期 {{ result.periods.current.from }} 至 {{ result.periods.current.to }}：Review {{ result.periods.current.review.eligibleDocumentCount }} 条 / QA {{ result.periods.current.qa.eligibleDocumentCount }} 条独立原文。</p>
      <p>比较期 {{ result.periods.previous.from }} 至 {{ result.periods.previous.to }}：Review {{ result.periods.previous.review.eligibleDocumentCount }} 条 / QA {{ result.periods.previous.qa.eligibleDocumentCount }} 条独立原文。</p>
      <small>本期重复原文 {{ result.periods.current.review.duplicateDocumentCount + result.periods.current.qa.duplicateDocumentCount }} 条 · 因授权依据缺失排除 {{ result.periods.current.review.excludedUnauthorizedCount + result.periods.current.qa.excludedUnauthorizedCount }} 条。</small>
      <details><summary>样本来源与覆盖限制</summary><p v-for="gap in result.dataGaps" :key="gap">{{ gap }}</p>
        <template v-for="(period, key) in result.periods" :key="key"><small>{{ period.from }} 至 {{ period.to }} · 扫描 {{ period.scannedDocumentCount }} 条{{ period.candidateTruncated ? '（已截断）' : '' }}</small>
          <small v-for="(source, index) in [...period.review.sources, ...period.qa.sources]" :key="index">来源 {{ source.sourceReference }} · 授权依据 {{ source.authorizationReference ?? '不适用（合成来源）' }} · {{ source.documentCount }} 条</small>
        </template>
      </details>
      <section v-for="group in findings" :key="group.kind">
        <strong>{{ group.label }}</strong>
        <p v-if="!group.issues.length">当前标注样本未发现此类问题标签；规则未命中不表示问题不存在。</p>
        <article v-for="finding in group.issues" :key="finding.issueCode">
          <strong>{{ labels[finding.issueCode] }} · 趋势 {{ trends[finding.trend] }}<template v-if="finding.trend === 'unknown'">（unknown）</template></strong>
          <small>本期命中 {{ finding.current.matchedDocumentCount }} / 合格样本 {{ finding.current.eligibleDocumentCount }} · 样本内占比 {{ share(finding.current.matchedDocumentCount, finding.current.eligibleDocumentCount, finding.current.sampleShare) }}</small>
          <small>比较期命中 {{ finding.previous.matchedDocumentCount }} / 合格样本 {{ finding.previous.eligibleDocumentCount }} · 样本内占比 {{ share(finding.previous.matchedDocumentCount, finding.previous.eligibleDocumentCount, finding.previous.sampleShare) }}</small>
          <small>{{ finding.trendReason }}</small>
          <template v-for="(period, periodName) in { current: finding.current, previous: finding.previous }" :key="periodName">
            <div v-for="evidence in period.evidence" :key="evidence.annotationId">
              <blockquote><span class="clamp">{{ evidence.quote }}</span></blockquote>
              <small>{{ periodName === 'current' ? '本期' : '比较期' }} · {{ evidence.reviewedAt }} · {{ evidence.sourceType === 'synthetic' ? '[合成数据] ' : '' }}{{ evidence.sourceReference }} · {{ evidence.labelingMethod }}</small>
              <button type="button" :disabled="evidenceLoading" @click="store.loadAnnotation(evidence.annotationId)">查看归档原文 #{{ evidence.annotationId }}</button>
            </div>
            <small v-if="period.evidenceTruncated">仅展示前 5 条代表证据，统计包含全部匹配样本。</small>
          </template>
        </article>
      </section>
    </template>
    <p v-if="evidenceLoading" role="status">正在读取归档原文。</p>
    <article v-if="selectedAnnotation" aria-label="VOC 归档原文">
      <strong>{{ selectedAnnotation.archivedDocument.sourceType === 'synthetic' ? '[合成数据] ' : '' }}归档原文 · 标注版本 {{ selectedAnnotation.revision }}</strong>
      <small>{{ selectedAnnotation.archivedDocument.asin }} · {{ selectedAnnotation.archivedDocument.marketplace }} · {{ selectedAnnotation.archivedDocument.reviewedAt }}</small>
      <small>来源：{{ selectedAnnotation.archivedDocument.sourceReference }}</small>
      <p>{{ selectedAnnotation.archivedDocument.title }}</p>
      <details class="long-text"><summary>展开归档原文</summary><p>{{ selectedAnnotation.archivedDocument.content }}</p></details>
      <small>内容版本：{{ selectedAnnotation.documentContentHash }}</small>
      <button v-if="canWrite" type="button" @click="store.beginManualAnnotation(selectedAnnotation.archivedDocument)">纠正此版本标签</button>
      <button type="button" @click="selectedAnnotation = null">关闭归档</button>
    </article>
    <form v-if="manualDocument" aria-label="人工问题标注" @submit.prevent="store.saveAnnotation()">
      <strong>人工标注 · {{ manualDocument.asin }}{{ manualDocument.sourceType === 'synthetic' ? ' [合成数据]' : '' }}</strong>
      <label>问题主题<select v-model="manualIssue"><option v-for="code in reviewIssueCodes" :key="code" :value="code">{{ labels[code] }}</option></select></label>
      <label>极性<select v-model="manualPolarity"><option value="complaint">投诉</option><option value="praise">称赞</option><option value="neutral">中性 / 纠正误判</option><option value="unclear">不确定</option></select></label>
      <label>原文精确片段<textarea v-model="manualQuote" rows="4" maxlength="1000" /></label>
      <small>保留历史标注。若原文已更新，需要重新载入当前原文后标注。</small>
      <button type="submit" :disabled="saving || !canWrite || !manualQuote.trim()">{{ saving ? '保存中…' : '保存人工标注' }}</button>
      <button type="button" @click="manualDocument = null">取消标注</button>
    </form>
  </details>
</template>

<style scoped>
.review-insights { margin: 10px 0; }
summary { cursor: pointer; }
label { display: grid; gap: 4px; margin: 8px 0; }
input, textarea, select { box-sizing: border-box; width: 100%; padding: 6px; color: inherit; background: transparent; border: 1px solid var(--border-color); border-radius: 4px; }
button { margin: 6px 4px 6px 0; cursor: pointer; }
article, form { padding-block: 10px; border-top: 1px solid var(--border-color); }
small { display: block; overflow-wrap: anywhere; }
p, blockquote { white-space: pre-wrap; overflow-wrap: anywhere; }
blockquote { margin: 6px 0; padding-left: 8px; border-left: 2px solid var(--border-color); }
.clamp { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.long-text summary { margin-bottom: 4px; }
</style>
