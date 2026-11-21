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
  async function startIndexing(documentId?: number): Promise<void> {
    if (indexing.value) return;
    stopTimer();
    const current = ++sequence;
    loading.value = false;
    const offset = status.value?.offset ?? 0;
    const rows = status.value?.documents ?? [];
    const target = rows.find((row) => row.documentId === documentId);
    const sameDay = rows.filter((row) => row.reviewedAt === target?.reviewedAt && row.marketplace === target?.marketplace
      && row.asin === target?.asin && row.sourceType === target?.sourceType);
    if (documentId !== undefined && (!target || target.state !== "failed" || sameDay.length !== 1)) {
      error.value = !target || target.state !== "failed"
        ? "只能重试当前页中失败的原文。"
        : "同一天还有其他原文，按日期重试会连带处理它们；请改用「生成 / 重试本页语义索引」。";
      return;
    }
    indexing.value = true; error.value = null; message.value = null;
    try {
      const receipt = await reviewIndexingApi.start(documentId === undefined ? scope(offset)
        : { marketplace: target!.marketplace, asins: [target!.asin], sourceType: target!.sourceType, from: target!.reviewedAt, to: target!.reviewedAt, limit: 1, offset: 0 });
      if (current === sequence) {
        message.value = documentId === undefined
          ? `已受理本页 ${receipt.documentCount} 条原文；完成状态以索引查询为准。`
          : `已重试原文 #${documentId}；受理 ${receipt.documentCount} 条，完成状态以索引查询为准。`;
        await loadStatus(offset);
      }
    } catch (cause) { if (current === sequence) error.value = cause instanceof Error ? cause.message : "索引任务提交失败"; }
    finally { indexing.value = false; }
  }
  function setOpen(value: boolean): void { opened = value; stopTimer(); if (value) void loadStatus(); }
  return { status, loading, indexing, error, message, loadStatus, startIndexing, setOpen };
});
