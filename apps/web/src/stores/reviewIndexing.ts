import { onScopeDispose, ref, watch } from "vue";
import { defineStore } from "pinia";
import type { ReviewEmbeddingIndexStatus } from "@amazon-monitor/shared";
import { reviewIndexingApi } from "../api-review-indexing";
import { useReviewDocumentsStore } from "./reviewDocuments";
import { useSessionStore } from "./session";

export const useReviewIndexingStore = defineStore("reviewIndexing", () => {
  const documents = useReviewDocumentsStore();
  const session = useSessionStore();
  const status = ref<ReviewEmbeddingIndexStatus | null>(null);
  const loading = ref(false);
  const indexing = ref(false);
  const error = ref<string | null>(null);
  const message = ref<string | null>(null);
  let opened = false;
  let sequence = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopTimer = () => { if (timer) clearTimeout(timer); timer = undefined; };
  onScopeDispose(() => { opened = false; sequence += 1; stopTimer(); });
  const scope = (offset = 0) => ({ marketplace: documents.marketplace, asins: [documents.asin.trim().toUpperCase()], sourceType: documents.sourceType,
    from: documents.from || undefined, to: documents.to || undefined, limit: 25, offset });
  watch([() => documents.marketplace, () => documents.asin, () => documents.sourceType, () => documents.from, () => documents.to,
    () => documents.corpusRevision, () => session.user?.id, () => session.organization?.id], (current, previous) => {
    sequence += 1; stopTimer(); status.value = null; error.value = null; message.value = null; loading.value = false;
    if (opened && session.user && current[5] !== previous[5]) void loadStatus();
  }, { flush: "sync" });

  async function loadStatus(offset = 0): Promise<void> {
    stopTimer();
    const current = ++sequence;
    loading.value = true; error.value = null;
    try {
      const response = await reviewIndexingApi.status(scope(offset));
      if (current === sequence) {
        status.value = response;
        if (opened && response.totals?.processing) timer = setTimeout(() => { void loadStatus(offset); }, 1000);
      }
    } catch (cause) { if (current === sequence) error.value = cause instanceof Error ? cause.message : "索引状态读取失败"; }
    finally { if (current === sequence) loading.value = false; }
  }
  async function startIndexing(): Promise<void> {
    if (indexing.value) return;
    stopTimer();
    const current = ++sequence;
    loading.value = false;
    const offset = status.value?.offset ?? 0;
    indexing.value = true; error.value = null; message.value = null;
    try {
      const receipt = await reviewIndexingApi.start(scope(offset));
      if (current === sequence) { message.value = `已受理本页 ${receipt.documentCount} 条原文；完成状态以索引查询为准。`; await loadStatus(offset); }
    } catch (cause) { if (current === sequence) error.value = cause instanceof Error ? cause.message : "索引任务提交失败"; }
    finally { indexing.value = false; }
  }
  function setOpen(value: boolean): void { opened = value; stopTimer(); if (value) void loadStatus(); }
  return { status, loading, indexing, error, message, loadStatus, startIndexing, setOpen };
});
