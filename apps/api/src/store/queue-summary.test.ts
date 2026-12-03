import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, initSchema, openAppStoreHandle } from "../store.js";

describe("getQueueSummary", () => {
  it("groups depth by task type and reports the oldest pending age", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const today = "2026-12-03";

    store.pushJob("keyword", 1, today, 1);
    store.pushJob("keyword", 2, today, 1);
    store.pushJob("category", 3, today, 1);
    db.prepare("UPDATE amazon_collect_job_queue SET status = 'processing' WHERE task_type = 'keyword' AND target_id = 2").run();
    db.prepare("UPDATE amazon_collect_job_queue SET status = 'failed' WHERE task_type = 'category'").run();
    db.prepare("UPDATE amazon_collect_job_queue SET created_at = ? WHERE task_type = 'keyword' AND target_id = 1").run(
      new Date(Date.now() - 90 * 60 * 1000).toISOString()
    );

    const summary = store.getQueueSummary(1);
    const keyword = summary.find((row) => row.taskType === "keyword");
    expect(keyword).toMatchObject({ pending: 1, processing: 1, failed: 0 });
    expect(keyword?.oldestPendingMinutes).toBeGreaterThanOrEqual(89);
    expect(keyword?.oldestPendingAt).toEqual(expect.any(String));

    const category = summary.find((row) => row.taskType === "category");
    expect(category).toMatchObject({ pending: 0, processing: 0, failed: 1 });
    expect(category?.oldestPendingAt).toBeNull();

    db.close();
  });
});

describe("collect task log indexes", () => {
  it("creates the time-range indexes used by throughput and failure queries", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const names = (db.prepare("PRAGMA index_list(amazon_collect_task_log)").all() as Array<{ name: string }>).map(
      (row) => row.name
    );
    expect(names).toEqual(
      expect.arrayContaining(["idx_collect_task_log_org_time", "idx_collect_task_log_type_time"])
    );
    db.close();
  });
});

describe("openAppStore optimize pragma", () => {
  it("opens a file-backed store and keeps working after PRAGMA optimize", async () => {
    const directory = await mkdtemp(join(tmpdir(), "amzn-store-"));
    const path = join(directory, "amazon-monitor.sqlite");
    const handle = openAppStoreHandle(path);
    try {
      expect(handle.store.listCategoryMonitors()).toEqual([]);
    } finally {
      handle.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
