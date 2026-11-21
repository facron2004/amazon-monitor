import { ref, watch } from "vue";
import { defineStore } from "pinia";
import type { DataCoverageReport, ReviewDocumentSource, ReviewSearchResult } from "@amazon-monitor/shared";
import { reviewDocumentsApi } from "../api-review-documents";
import { useAgentWorkspaceStore } from "./agentWorkspace";
import { useSessionStore } from "./session";

export const useReviewDocumentsStore = defineStore("reviewDocuments", () => {
  const sourceType = ref<ReviewDocumentSource>("synthetic");
  const sourceReference = ref("synthetic-demo-v1");
  const authorizationReference = ref("");
  const format = ref<"json" | "csv">("json");
  const importText = ref("");
  const marketplace = ref("amazon.com");
  const asin = ref("B0SYNTH001");
  const query = ref("leaking lid");
  const queryVector = ref("");
  const from = ref("");
  const to = ref("");
  const result = ref<ReviewSearchResult | null>(null);
  const importing = ref(false);
  const searching = ref(false);
  const error = ref<string | null>(null);
  const importResult = ref<string | null>(null);
  const indexingNotice = ref<string | null>(null);
  const corpusRevision = ref(0);
  const lastSearch = ref<Parameters<typeof reviewDocumentsApi.search>[0] | null>(null);
  const coverage = ref<DataCoverageReport | null>(null);
  const coverageLoading = ref(false);
  const coverageError = ref<string | null>(null);
  let coverageSequence = 0;
  let searchSequence = 0;
  const isoDate = /^\d{4}-\d{2}-\d{2}$/u;
  function orderedWindow(start: string, end: string, label: string): string | null {
    if (!start && !end) return null;
    if (!isoDate.test(start) || !isoDate.test(end) || start > end) return `${label}须同时填写，且开始日期不能晚于结束日期。`;
    return null;
  }
  watch([sourceType, marketplace, asin, query, queryVector, from, to], () => {
    searchSequence += 1; result.value = null; lastSearch.value = null; searching.value = false;
  }, { flush: "sync" });
  function invalidateCoverage(): void {
    coverageSequence += 1; coverage.value = null; coverageLoading.value = false; coverageError.value = null;
  }
  watch([sourceType, marketplace, asin, from, to], invalidateCoverage, { flush: "sync" });
  const session = useSessionStore();
  watch([() => session.user?.id, () => session.organization?.id], () => {
    searchSequence += 1; result.value = null; lastSearch.value = null; searching.value = false;
    importResult.value = null; indexingNotice.value = null; error.value = null; invalidateCoverage();
  }, { flush: "sync" });

  async function loadCoverage(offset = 0): Promise<void> {
    const sequence = ++coverageSequence;
    coverageLoading.value = true; coverageError.value = null;
    const windowError = orderedWindow(from.value, to.value, "覆盖日期");
    if (windowError) { coverageError.value = windowError; coverageLoading.value = false; return; }
    const end = to.value || new Date().toISOString().slice(0, 10);
    const start = from.value || new Date(Date.parse(`${end}T00:00:00.000Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
    try {
      const response = await reviewDocumentsApi.coverage({ from: start, to: end, marketplace: marketplace.value,
        asins: [asin.value.trim().toUpperCase()], reviewSourceType: sourceType.value, limit: 25, offset });
      if (sequence === coverageSequence) coverage.value = response;
    } catch (cause) { if (sequence === coverageSequence) coverageError.value = cause instanceof Error ? cause.message : "覆盖查询失败"; }
    finally { if (sequence === coverageSequence) coverageLoading.value = false; }
  }

  function loadSample(): void {
    sourceType.value = "synthetic"; sourceReference.value = "synthetic-demo-v1"; format.value = "json";
    importText.value = JSON.stringify([
      { externalId: "demo-review-1", title: "Leaking lid", content: "The lid leaks when the bottle is tilted. 合成样例：瓶盖漏水。", documentType: "review", rating: 1, embedding: { model: "synthetic-demo-3", vector: [1, 0, 0] } },
      { externalId: "demo-review-2", title: "Handle broke", content: "The handle broke after normal use. 合成样例：把手断裂。", documentType: "review", rating: 2, embedding: { model: "synthetic-demo-3", vector: [0, 1, 0] } },
      { externalId: "demo-qa-1", title: "Does the lid seal?", content: "Question: Does the lid leak? Answer: Close the seal firmly. 合成问答。", documentType: "qa", rating: null, embedding: { model: "synthetic-demo-3", vector: [1, 0, 0] } },
    ].map((row) => ({ ...row, marketplace: "amazon.com", asin: "B0SYNTH001", reviewedAt: new Date().toISOString().slice(0, 10) })), null, 2);
    queryVector.value = JSON.stringify({ model: "synthetic-demo-3", vector: [1, 0, 0] });
  }

  async function importDocuments(): Promise<void> {
    if (importing.value) return;
    if (sourceType.value === "authorized_import" && !authorizationReference.value.trim()) {
      error.value = "已授权导入必须填写授权依据。"; importResult.value = null; return;
    }
    importing.value = true; error.value = null; importResult.value = null;
    try {
      const provenance = { sourceType: sourceType.value, sourceReference: sourceReference.value, authorizationReference: authorizationReference.value.trim() || null };
      const body = format.value === "json" ? { ...provenance, format: "json" as const, documents: JSON.parse(importText.value) as unknown }
        : { ...provenance, format: "csv" as const, csv: importText.value };
      const counts = await reviewDocumentsApi.import(body);
      importResult.value = `新增 ${counts.inserted} 条，更新 ${counts.updated} 条`;
      indexingNotice.value = counts.semanticIndexing === "accepted" ? "全文索引已更新，语义索引正在后台处理，请查询语义索引状态。"
        : counts.semanticIndexing === "not_configured" ? "全文索引已更新；自动语义服务未启用。" : null;
      corpusRevision.value += 1;
      result.value = null; lastSearch.value = null; searchSequence += 1; searching.value = false;
      invalidateCoverage();
    } catch (cause) { error.value = cause instanceof Error ? cause.message : "导入失败"; }
    finally { importing.value = false; }
  }

  async function search(): Promise<void> {
    const sequence = ++searchSequence;
    searching.value = true; error.value = null; result.value = null;
    const windowError = orderedWindow(from.value, to.value, "评论日期");
    if (windowError || !query.value.trim()) {
      error.value = windowError ?? "请填写检索问题。"; searching.value = false; return;
    }
    try {
      const embedding = queryVector.value.trim() ? JSON.parse(queryVector.value) as unknown : undefined;
      // The API validates the supplied vector, model, and dimensions before searching.
      const body = { marketplace: marketplace.value, asins: [asin.value.trim().toUpperCase()], query: query.value.trim(),
        sourceType: sourceType.value, mode: "hybrid" as const, from: from.value || undefined, to: to.value || undefined,
        ...(embedding ? { queryEmbedding: embedding } : {}) };
      const input = body as Parameters<typeof reviewDocumentsApi.search>[0];
      const response = await reviewDocumentsApi.search(input);
      if (sequence === searchSequence) { result.value = response; lastSearch.value = input; }
    } catch (cause) { if (sequence === searchSequence) error.value = cause instanceof Error ? cause.message : "检索失败"; }
    finally { if (sequence === searchSequence) searching.value = false; }
  }
  async function research(): Promise<void> {
    const input = lastSearch.value;
    if (!input || !result.value?.hits.length) return;
    const workspace = useAgentWorkspaceStore();
    await workspace.startRun({ input: `研究 ASIN ${input.asins.join("、")} 的评论文本，检索问题：${input.query}`, taskType: "investigation",
      freshness: { datasets: ["review_text"], asin: input.asins[0], marketplace: input.marketplace,
        reviewSourceType: input.sourceType, from: input.from, to: input.to,
        ...(input.queryEmbedding ? { reviewQueryEmbedding: { query: input.query, ...input.queryEmbedding } } : {}) } });
  }
  return { sourceType, sourceReference, authorizationReference, format, importText, marketplace, asin, query, queryVector, from, to,
    result, importing, searching, error, importResult, indexingNotice, corpusRevision, coverage, coverageLoading, coverageError,
    loadSample, importDocuments, search, research, loadCoverage };
});
