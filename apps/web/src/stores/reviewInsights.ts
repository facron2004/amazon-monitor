import { ref, watch } from "vue";
import { defineStore } from "pinia";
import type { ReviewInsightResult, ReviewIssueAnnotation, ReviewIssueCode, ReviewIssuePolarity } from "@amazon-monitor/shared";
import { reviewInsightsApi } from "../api-review-insights";
import { useAgentWorkspaceStore } from "./agentWorkspace";
import { useReviewDocumentsStore } from "./reviewDocuments";
import { useSessionStore } from "./session";

export const useReviewInsightsStore = defineStore("reviewInsights", () => {
  const documents = useReviewDocumentsStore();
  const session = useSessionStore();
  const result = ref<ReviewInsightResult | null>(null);
  const analyzing = ref(false);
  const error = ref<string | null>(null);
  const comparisonFrom = ref("");
  const comparisonTo = ref("");
  const maxRating = ref<number | null>(3);
  const selectedAnnotation = ref<ReviewIssueAnnotation | null>(null);
  const evidenceLoading = ref(false);
  const manualDocument = ref<ReviewIssueAnnotation["archivedDocument"] | null>(null);
  const manualIssue = ref<ReviewIssueCode>("water_leak");
  const manualPolarity = ref<ReviewIssuePolarity>("complaint");
  const manualQuote = ref("");
  const saving = ref(false);
  const saveMessage = ref<string | null>(null);
  let analysisSequence = 0;
  let evidenceSequence = 0;
  let scopeSequence = 0;
  const isoDate = /^\d{4}-\d{2}-\d{2}$/u;
  function orderedWindow(start: string, end: string): boolean {
    return Boolean(start) && Boolean(end) && isoDate.test(start) && isoDate.test(end) && start <= end;
  }
  watch([() => documents.marketplace, () => documents.asin, () => documents.sourceType, () => documents.from, () => documents.to,
    () => documents.corpusRevision, () => session.organization?.id, () => session.user?.id, comparisonFrom, comparisonTo, maxRating], () => {
    analysisSequence += 1; evidenceSequence += 1; scopeSequence += 1;
    result.value = null; selectedAnnotation.value = null; manualDocument.value = null; error.value = null; saveMessage.value = null;
    analyzing.value = false; evidenceLoading.value = false;
  }, { flush: "sync" });

  async function analyze(): Promise<void> {
    if (analyzing.value) return;
    const sequence = ++analysisSequence;
    analyzing.value = true; error.value = null; result.value = null;
    try {
      if (Boolean(comparisonFrom.value) !== Boolean(comparisonTo.value)) throw new Error("请完整填写比较期的起止日期，或同时留空。");
      if ((comparisonFrom.value || comparisonTo.value) && !orderedWindow(comparisonFrom.value, comparisonTo.value)) throw new Error("比较期开始日期不能晚于结束日期。");
      if ((documents.from || documents.to) && !orderedWindow(documents.from, documents.to)) throw new Error("评论日期须同时填写，且开始日期不能晚于结束日期。");
      const to = documents.to || new Date().toISOString().slice(0, 10);
      const from = documents.from || new Date(Date.parse(`${to}T00:00:00.000Z`) - 6 * 86_400_000).toISOString().slice(0, 10);
      if (comparisonTo.value && !(comparisonTo.value < from)) throw new Error("比较期必须早于本期，且不能与本期重叠。");
      const response = await reviewInsightsApi.analyze({ marketplace: documents.marketplace, asins: [documents.asin.trim().toUpperCase()],
        sourceType: documents.sourceType, from, to, ...(maxRating.value === null ? {} : { maxRating: maxRating.value }),
        ...(comparisonFrom.value && comparisonTo.value ? { comparison: { from: comparisonFrom.value, to: comparisonTo.value } } : {}) });
      if (sequence === analysisSequence) result.value = response;
    } catch (cause) { if (sequence === analysisSequence) error.value = cause instanceof Error ? cause.message : "问题分析失败"; }
    finally { if (sequence === analysisSequence) analyzing.value = false; }
  }

  async function loadAnnotation(id: number): Promise<void> {
    const sequence = ++evidenceSequence;
    evidenceLoading.value = true; selectedAnnotation.value = null; error.value = null;
    try {
      const annotation = await reviewInsightsApi.annotation(id);
      if (sequence === evidenceSequence) selectedAnnotation.value = annotation;
    } catch (cause) { if (sequence === evidenceSequence) error.value = cause instanceof Error ? cause.message : "原文归档读取失败"; }
    finally { if (sequence === evidenceSequence) evidenceLoading.value = false; }
  }

  function beginManualAnnotation(document: ReviewIssueAnnotation["archivedDocument"]): void {
    manualDocument.value = document; manualIssue.value = "water_leak"; manualPolarity.value = document.documentType === "qa" ? "unclear" : "complaint";
    manualQuote.value = document.content.slice(0, 1000); error.value = null; saveMessage.value = null;
  }

  async function saveAnnotation(): Promise<void> {
    const document = manualDocument.value;
    const quote = manualQuote.value.trim();
    if (!document || saving.value || !quote) return;
    const sequence = scopeSequence;
    saving.value = true; error.value = null; saveMessage.value = null;
    try {
      const annotation = await reviewInsightsApi.annotate(document.id, { documentContentHash: document.contentHash,
        issueCode: manualIssue.value, polarity: manualPolarity.value, evidenceQuote: quote, confidence: null });
      if (sequence === scopeSequence) {
        analysisSequence += 1; analyzing.value = false; result.value = null; manualDocument.value = null;
        saveMessage.value = `人审标注已保存（版本 ${annotation.revision}）；请重新分析查看统计。`;
        await loadAnnotation(annotation.id);
      }
    } catch (cause) { if (sequence === scopeSequence) error.value = cause instanceof Error ? cause.message : "人审标注保存失败"; }
    finally { if (sequence === scopeSequence) saving.value = false; }
  }

  async function investigateWithAgent(): Promise<void> {
    const current = result.value;
    if (!current) return;
    const workspace = useAgentWorkspaceStore();
    await workspace.startRun({
      input: `结合 VOC 问题标签与评论证据调查 ${current.sourceScope.marketplace} ASIN ${current.sourceScope.asins.join("、")}（区间 ${current.periods.current.from} 至 ${current.periods.current.to}），区分已核验事实与跨源假设。`,
      taskType: "investigation",
      freshness: {
        datasets: ["review_text"],
        asin: current.sourceScope.asins[0],
        marketplace: current.sourceScope.marketplace,
        reviewSourceType: current.sourceType,
        from: current.periods.current.from,
        to: current.periods.current.to,
      },
    });
  }

  return { result, analyzing, error, comparisonFrom, comparisonTo, maxRating, selectedAnnotation, evidenceLoading,
    manualDocument, manualIssue, manualPolarity, manualQuote, saving, saveMessage, analyze, loadAnnotation, beginManualAnnotation, saveAnnotation, investigateWithAgent };
});
