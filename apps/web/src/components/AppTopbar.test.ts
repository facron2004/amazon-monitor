import { describe, expect, it, vi } from "vitest";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia } from "pinia";
import { ref } from "vue";
import { isoDate, type QueueStats } from "@amazon-monitor/shared";
import AppTopbar from "./AppTopbar.vue";

vi.mock("../composables/useWriteAccess", () => ({
  useWriteAccess: () => ({ canWrite: ref(true) })
}));

function queueStats(pendingCount: number, processingCount: number): QueueStats {
  return {
    pendingCount,
    processingCount,
    completedRecentCount: 0,
    failedRecentCount: 0,
    oldestPendingAgeMs: 0
  };
}

async function renderTopbar(options: {
  loading?: boolean;
  collecting?: boolean;
  queueStats: QueueStats | null;
}) {
  const app = createSSRApp(AppTopbar, {
    loading: options.loading ?? false,
    collecting: options.collecting ?? false,
    activeTabLabel: "总览",
    selectedDate: isoDate(),
    freshness: [],
    queueStats: options.queueStats,
    workerStatus: null
  });
  app.use(createPinia());
  return renderToString(app);
}

function collectButton(html: string): string {
  return html.match(/<button[^>]*class="primary topbar-collect"[^>]*>/)?.[0] ?? "";
}

describe("topbar collection status", () => {
  it("shows background work and blocks duplicate collection while a job is processing", async () => {
    const html = await renderTopbar({ queueStats: queueStats(2, 1) });

    expect(html).toContain("后台采集中");
    expect(html).toContain("队列处理中");
    expect(html).toContain("采集中 1");
    expect(html).toContain("待处理 2");
    expect(collectButton(html)).toContain("disabled");
  });

  it("keeps pending-only work visibly distinct from ready", async () => {
    const html = await renderTopbar({ queueStats: queueStats(1, 0) });

    expect(html).toContain("队列待处理");
    expect(html).toContain("队列处理中");
    expect(html).not.toContain(">就绪<");
    expect(collectButton(html)).toContain("disabled");
  });

  it("returns to ready and re-enables collection only when the queue is empty", async () => {
    const html = await renderTopbar({ queueStats: queueStats(0, 0) });

    expect(html).toContain(">就绪<");
    expect(html).toContain("开始采集");
    expect(html).toContain("队列空闲");
    expect(collectButton(html)).not.toContain("disabled");
  });

  it("uses an explicit startup label while enqueueing and caps dates at today", async () => {
    const html = await renderTopbar({ collecting: true, queueStats: null });

    expect(html).toContain("采集启动中");
    expect(html).toContain(`max="${isoDate()}"`);
    expect(collectButton(html)).toContain("disabled");
  });
});
