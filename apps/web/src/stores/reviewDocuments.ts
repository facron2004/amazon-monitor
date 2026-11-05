import { ref, watch } from "vue";
import { defineStore } from "pinia";
import type { ReviewDocumentSource, ReviewSearchResult } from "@amazon-monitor/shared";
import { reviewDocumentsApi } from "../api-review-documents";
import { useAgentWorkspaceStore } from "./agentWorkspace";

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
  const lastSearch = ref<Parameters<typeof reviewDocumentsApi.search>[0] | null>(null);
  let searchSequence = 0;
  watch([sourceType, marketplace, asin, query, queryVector, from, to], () => {
    searchSequence += 1; result.value = null; lastSearch.value = null; searching.value = false;
  }, { flush: "sync" });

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
    importing.value = true; error.value = null; importResult.value = null;
    try {
      const provenance = { sourceType: sourceType.value, sourceReference: sourceReference.value, authorizationReference: authorizationReference.value.trim() || null };
      const body = format.value === "json" ? { ...provenance, format: "json" as const, documents: JSON.parse(importText.value) as unknown }
        : { ...provenance, format: "csv" as const, csv: importText.value };
      const counts = await reviewDocumentsApi.import(body);
      importResult.value = `新增 ${counts.inserted} 条，更新 ${counts.updated} 条`;
      result.value = null; lastSearch.value = null; searchSequence += 1; searching.value = false;
    } catch (cause) { error.value = cause instanceof Error ? cause.message : "导入失败"; }
    finally { importing.value = false; }
  }

  async function search(): Promise<void> {
    const sequence = ++searchSequence;
    searching.value = true; error.value = null; result.value = null;
    try {
      const embedding = queryVector.value.trim() ? JSON.parse(queryVector.value) as unknown : undefined;
      // The API validates the supplied vector, model, and dimensions before searching.
      const body = { marketplace: marketplace.value, asins: [asin.value.trim().toUpperCase()], query: query.value,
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
    result, importing, searching, error, importResult, loadSample, importDocuments, search, research };
});
