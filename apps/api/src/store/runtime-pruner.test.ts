import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";
import { pruneRuntimeTables } from "./runtime-pruner.js";

describe("runtime pruner", () => {
  let store: ReturnType<typeof createStore>;
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    store = createStore(db);
  });

  it("deletes terminal queue rows beyond the per-type retention, keeping newest", () => {
    const ids: number[] = [];
    for (let i = 0; i < 520; i++) {
      const job = store.pushJob("keyword", 400 + i, "2026-06-01");
      const claimed = store.claimNextJob("pruner-test", 60_000)!;
      store.completeJob(claimed.id, claimed.leaseOwner, claimed.leaseToken);
      ids.push(job.id);
    }

    const result = pruneRuntimeTables(db);
    expect(result.queueTerminalDeleted).toBeGreaterThan(0);

    const remaining = db
      .prepare("SELECT id FROM amazon_collect_job_queue WHERE status = 'completed' ORDER BY id")
      .all() as Array<{ id: number }>;
    // 保留最近 500 条：最后 500 个 id 必须都在
    const kept = new Set(remaining.map((row) => row.id));
    for (const id of ids.slice(-500)) {
      expect(kept.has(id)).toBe(true);
    }
    // 更早的被裁掉
    expect(kept.size).toBe(500);
  });

  it("never deletes pending or processing rows", () => {
    for (let i = 0; i < 5; i++) {
      store.pushJob("keyword", 700 + i, "2026-06-01");
    }
    const claimed = store.claimNextJob("pruner-test", 60_000)!;

    const result = pruneRuntimeTables(db);
    expect(result.queueTerminalDeleted).toBe(0);

    const statuses = db
      .prepare("SELECT status, COUNT(*) AS n FROM amazon_collect_job_queue GROUP BY status")
      .all() as Array<{ status: string; n: number }>;
    const byStatus = new Map(statuses.map((row) => [row.status, row.n]));
    expect(byStatus.get("pending")).toBe(4);
    expect(byStatus.get("processing")).toBe(1);
    expect(claimed.status).toBe("processing");
  });

  it("prunes task logs beyond retention, keeping the newest", () => {
    for (let i = 0; i < 2100; i++) {
      store.insertTaskLog({
        orgId: 1,
        taskType: "keyword",
        keywordId: null,
        keyword: `k${i}`,
        marketplace: "www.amazon.com",
        status: "success",
        startTime: "2026-06-01T00:00:00.000Z",
        endTime: "2026-06-01T00:01:00.000Z",
        pageCount: 1,
        successCount: 1,
        failCount: 0,
        errorMessage: null,
        retryCount: 0
      });
    }

    const result = pruneRuntimeTables(db);
    expect(result.taskLogDeleted).toBe(100);

    const total = db.prepare("SELECT COUNT(*) AS total FROM amazon_collect_task_log").get() as { total: number };
    expect(total.total).toBe(2000);
    const maxId = db.prepare("SELECT MAX(id) AS maxId FROM amazon_collect_task_log").get() as { maxId: number };
    expect(maxId.maxId).toBe(2100);
  });

  it("prunes stale worker heartbeats but keeps recent ones", () => {
    db.prepare(`
      INSERT INTO amazon_worker_heartbeat (worker_id, pid, host, started_at, last_beat_at, version)
      VALUES ('stale-worker', 1, 'h', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'test')
    `).run();
    db.prepare(`
      INSERT INTO amazon_worker_heartbeat (worker_id, pid, host, started_at, last_beat_at, version)
      VALUES ('live-worker', 2, 'h', ?, ?, 'test')
    `).run(new Date(Date.now() - 1000).toISOString(), new Date().toISOString());

    const result = pruneRuntimeTables(db);
    expect(result.heartbeatDeleted).toBe(1);

    const remaining = db
      .prepare("SELECT worker_id FROM amazon_worker_heartbeat")
      .all() as Array<{ worker_id: string }>;
    expect(remaining.map((row) => row.worker_id)).toEqual(["live-worker"]);
  });

  it("is a no-op when tables are within retention", () => {
    const job = store.pushJob("keyword", 900, "2026-06-01");
    const claimed = store.claimNextJob("pruner-test", 60_000)!;
    store.completeJob(claimed.id, claimed.leaseOwner, claimed.leaseToken);

    const result = pruneRuntimeTables(db, { screenshotDir: join(tmpdir(), "pruner-noop-missing-dir") });
    expect(result).toEqual({ queueTerminalDeleted: 0, taskLogDeleted: 0, heartbeatDeleted: 0, screenshotDeleted: 0 });
    expect(store.getJobStatus(job.id)?.status).toBe("completed");
  });

  it("deletes collector screenshots older than the retention window, keeping recent ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "screenshots-"));
    try {
      const oldDate = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const today = new Date().toISOString().slice(0, 10);
      writeFileSync(join(dir, `${oldDate}-ice-maker-p1-no-search-cards.png`), "old");
      writeFileSync(join(dir, `${today}-ice-maker-p1-no-search-cards.png`), "fresh");
      // Non-date filename falls back to mtime (now → recent, kept).
      writeFileSync(join(dir, "legacy-screenshot.png"), "legacy");

      const result = pruneRuntimeTables(db, { screenshotDir: dir });
      expect(result.screenshotDeleted).toBe(1);

      const remaining = readdirSync(dir);
      expect(remaining).toContain(`${today}-ice-maker-p1-no-search-cards.png`);
      expect(remaining).toContain("legacy-screenshot.png");
      expect(remaining).not.toContain(`${oldDate}-ice-maker-p1-no-search-cards.png`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
