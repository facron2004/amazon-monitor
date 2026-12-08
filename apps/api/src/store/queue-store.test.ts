import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initSchema, openAppStore } from "../store.js";
import { createQueueStore } from "./queue-store.js";
import { ensureQueueDedupIndex, queueSchemaSql } from "./schema/queue-schema.js";

describe("QueueStore", () => {
  let store: ReturnType<typeof openAppStore>;

  beforeEach(() => {
    // Open in-memory sqlite db for isolation
    store = openAppStore(":memory:");
    store.reset();
  });

  it("can push jobs and query status", () => {
    const job = store.pushJob("keyword", 42, "2026-06-11");
    expect(job).toMatchObject({
      taskType: "keyword",
      targetId: 42,
      date: "2026-06-11",
      status: "pending",
      retryCount: 0
    });

    const status = store.getJobStatus(job.id);
    expect(status).toMatchObject(job);
  });

  it("does not insert duplicate pending jobs", () => {
    const job1 = store.pushJob("keyword", 42, "2026-06-11");
    const job2 = store.pushJob("keyword", 42, "2026-06-11");

    expect(job1.id).toBe(job2.id);
    
    const list = store.listJobs();
    expect(list.length).toBe(1);
  });

  it("persists a forced rerun and waits for an active normal job to finish", () => {
    const normal = store.pushJob("keyword", 42, "2026-06-11");
    const claimedNormal = store.claimNextJob("test-worker", 60_000)!;
    const forced = store.pushJob("keyword", 42, "2026-06-11", 1, { forceRefresh: true });

    expect(forced.id).not.toBe(normal.id);
    expect(forced.forceRefresh).toBe(true);
    expect(store.claimNextJob("test-worker", 60_000)).toBeNull();

    store.completeJob(claimedNormal.id, claimedNormal.leaseOwner, claimedNormal.leaseToken);
    const claimedForced = store.claimNextJob("test-worker", 60_000)!;
    expect(claimedForced.id).toBe(forced.id);
    expect(claimedForced.forceRefresh).toBe(true);
  });

  it("drains normal and forced jobs queued before either is claimed", () => {
    const normal = store.pushJob("keyword", 42, "2026-06-11");
    const forced = store.pushJob("keyword", 42, "2026-06-11", 1, { forceRefresh: true });

    const claimed = store.claimNextJob("test-worker", 60_000);
    expect(claimed?.id).toBe(normal.id);
    expect(store.claimNextJob("other-worker", 60_000)).toBeNull();
    store.completeJob(claimed!.id, claimed!.leaseOwner, claimed!.leaseToken);
    expect(store.claimNextJob("other-worker", 60_000)?.id).toBe(forced.id);
  });

  it("retries a normal job before its queued forced rerun", () => {
    const normal = store.pushJob("keyword", 42, "2026-06-11");
    const claimed = store.claimNextJob("test-worker", 60_000)!;
    const forced = store.pushJob("keyword", 42, "2026-06-11", 1, { forceRefresh: true });
    store.failJob(claimed.id, claimed.leaseOwner, claimed.leaseToken, "temporary failure", 3);

    const retry = store.claimNextJob("test-worker", 60_000);
    expect(retry?.id).toBe(normal.id);
    expect(store.claimNextJob("other-worker", 60_000)).toBeNull();
    store.completeJob(retry!.id, retry!.leaseOwner, retry!.leaseToken);
    expect(store.claimNextJob("other-worker", 60_000)?.id).toBe(forced.id);
  });

  it("rolls back transaction work when the ownership guard is lost before commit", () => {
    expect(() => store.runInTransaction(
      () => {
        store.pushJob("keyword", 42, "2026-06-11");
      },
      () => {
        throw new DOMException("lost lease", "AbortError");
      }
    )).toThrowError("lost lease");

    expect(store.listJobs()).toEqual([]);
  });

  it("deduplicates jobs within an organization without merging organizations", () => {
    const secondOrganization = store.createOrganization({ name: "Second queue organization" });
    const first = store.pushJob("keyword", 42, "2026-06-11", 1);
    const duplicate = store.pushJob("keyword", 42, "2026-06-11", 1);
    const secondOrg = store.pushJob("keyword", 42, "2026-06-11", secondOrganization.id);

    expect(duplicate.id).toBe(first.id);
    expect(secondOrg.id).not.toBe(first.id);
    expect(store.listJobs(50, 0, 1)).toEqual([expect.objectContaining({ id: first.id, orgId: 1 })]);
    expect(store.listJobs(50, 0, secondOrganization.id)).toEqual([
      expect.objectContaining({ id: secondOrg.id, orgId: secondOrganization.id })
    ]);
  });

  it("queues batches in target order and preserves organization and forced-job deduplication", () => {
    const date = "2026-06-11";
    const org = store.createOrganization({ name: "Second batch organization" });
    const normal = store.pushJob("keyword", 42, date);
    const processing = store.claimNextJob("test-worker", 60_000)!;
    const forced = store.pushJob("keyword", 42, date, 1, { forceRefresh: true });
    const targets = [{ id: 8, orgId: 1 }, { id: 42, orgId: org.id }, { id: 42, orgId: 1 }, { id: 8, orgId: 1 }];

    const [first, second, reused, repeated] = store.pushJobs("keyword", targets, date);
    expect(first).toMatchObject({ targetId: 8, orgId: 1, forceRefresh: false });
    expect(second).toMatchObject({ targetId: 42, orgId: org.id, forceRefresh: false });
    expect(first.id).toBeLessThan(second.id);
    expect(reused).toEqual(forced);
    expect(repeated).toEqual(first);

    const reverseTargets = [...targets].reverse();
    const queued = store.pushJobs("keyword", reverseTargets, date, { forceRefresh: true });
    expect(queued.every((job) => job.forceRefresh)).toBe(true);
    expect(queued.map((job) => job.targetId)).toEqual(reverseTargets.map((target) => target.id));
    expect(queued[1]).toEqual(forced);
    expect(queued[0].id).toBeLessThan(queued[2].id);
    expect(store.pushJobs("keyword", reverseTargets, date)).toEqual(queued);
    expect(store.listJobs()).toHaveLength(6);
    expect(store.getJobStatus(normal.id)).toMatchObject({ status: "processing" });
    store.completeJob(processing.id, processing.leaseOwner, processing.leaseToken);
    expect(store.claimNextJob("test-worker", 60_000)?.id).toBe(forced.id);
  });

  it("claims jobs in order and locks them in processing status", () => {
    const job1 = store.pushJob("keyword", 101, "2026-06-11");
    const job2 = store.pushJob("keyword", 102, "2026-06-11");

    const claimed1 = store.claimNextJob("test-worker", 60_000);
    expect(claimed1).not.toBeNull();
    expect(claimed1?.id).toBe(job1.id);
    expect(claimed1?.status).toBe("processing");
    expect(claimed1?.startedAt).not.toBeNull();

    const claimed2 = store.claimNextJob("test-worker", 60_000);
    expect(claimed2?.id).toBe(job2.id);

    const claimed3 = store.claimNextJob("test-worker", 60_000);
    expect(claimed3).toBeNull();
  });

  it("merges new jobs and due retries by eligibility time and then by ID", () => {
    const db = new DatabaseSync(":memory:");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-11T00:00:03.000Z"));
    try {
      initSchema(db);
      const queue = createQueueStore(db);
      const [first, retry, tie, deferred, clockSkew] = [1, 2, 3, 4, 5]
        .map((targetId) => queue.pushJob("keyword", targetId, "2026-06-11"));
      const times = db.prepare("UPDATE amazon_collect_job_queue SET created_at = ?, next_attempt_at = ? WHERE id = ?");
      times.run("2026-06-11T00:00:00.000Z", null, first.id);
      times.run("2026-06-10T23:59:00.000Z", "2026-06-11T00:00:02.000Z", retry.id);
      times.run("2026-06-11T00:00:02.000Z", null, tie.id);
      times.run("2026-06-10T23:59:00.000Z", "2026-06-11T00:00:30.000Z", deferred.id);
      times.run("2026-06-11T00:00:05.000Z", null, clockSkew.id);

      const claimedIds = Array.from({ length: 4 }, () => queue.claimNextJob("worker", 60_000)?.id);
      expect(claimedIds).toEqual([first.id, retry.id, tie.id, clockSkew.id]);
      expect(queue.claimNextJob("worker", 60_000)).toBeNull();
      vi.advanceTimersByTime(27_000);
      expect(queue.claimNextJob("worker", 60_000)?.id).toBe(deferred.id);
    } finally {
      vi.useRealTimers();
      db.close();
    }
  });

  it("renews only matching unexpired leases for the worker in a single batch", () => {
    const db = new DatabaseSync(":memory:");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-11T00:00:00.000Z"));
    try {
      initSchema(db);
      const queue = createQueueStore(db);
      for (const targetId of [1, 2, 3, 4]) queue.pushJob("keyword", targetId, "2026-06-11");
      const valid = queue.claimNextJob("worker", 60_000)!;
      const expired = queue.claimNextJob("worker", 1000)!;
      const otherOwner = queue.claimNextJob("other-worker", 60_000)!;
      const pending = queue.listJobs().find((job) => job.targetId === 4)!;
      vi.advanceTimersByTime(1000);
      const prepare = vi.spyOn(db, "prepare");

      expect(queue.renewJobLeases("worker", [], 120_000)).toEqual(new Map());
      expect(queue.renewJobLeases("worker", [
        { id: valid.id, leaseToken: "stale-token" }, expired, otherOwner,
        { id: pending.id, leaseToken: "pending-token" }, valid
      ], 120_000)).toEqual(new Map([[valid.id, valid.leaseToken]]));
      expect(prepare).toHaveBeenCalledTimes(1);

      const expiries = db.prepare("SELECT lease_expires_at FROM amazon_collect_job_queue ORDER BY id").all();
      expect(expiries.map((row) => row.lease_expires_at)).toEqual([
        "2026-06-11T00:02:01.000Z", expired.leaseExpiresAt, otherOwner.leaseExpiresAt, null
      ]);
    } finally {
      vi.useRealTimers();
      db.close();
    }
  });

  it("reuses the ready probe and atomic claim for deferred jobs", () => {
    const db = new DatabaseSync(":memory:");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-11T00:00:00.000Z"));
    try {
      initSchema(db);
      const queue = createQueueStore(db);
      const deferred = queue.pushJob("keyword", 10, "2026-06-11");
      const ready = queue.pushJob("keyword", 11, "2026-06-11");
      db.prepare("UPDATE amazon_collect_job_queue SET next_attempt_at = ? WHERE id = ?")
        .run("2026-06-11T00:00:30.000Z", deferred.id);
      const prepare = vi.spyOn(db, "prepare");
      const exec = vi.spyOn(db, "exec");

      expect(queue.claimNextJob("test-worker", 60_000)).toMatchObject({
        id: ready.id, status: "processing", leaseOwner: "test-worker",
        startedAt: "2026-06-11T00:00:00.000Z", leaseExpiresAt: "2026-06-11T00:01:00.000Z"
      });
      expect(exec.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN IMMEDIATE", "COMMIT"]);
      exec.mockClear();
      expect(queue.claimNextJob("test-worker", 60_000)).toBeNull();
      expect(exec).not.toHaveBeenCalled();
      vi.advanceTimersByTime(30_000);
      expect(queue.claimNextJob("test-worker", 60_000)).toMatchObject({ id: deferred.id, nextAttemptAt: null });
      expect(prepare).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      db.close();
    }
  });

  it("skips idle claims and stale failures while another SQLite connection holds the write lock", () => {
    const dir = mkdtempSync(join(tmpdir(), "amazon-idle-claim-test-"));
    const filename = join(dir, "queue.sqlite");
    const db = new DatabaseSync(filename);
    const writer = new DatabaseSync(filename);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-11T00:00:00.000Z"));
    try {
      db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 0");
      db.exec(queueSchemaSql);
      ensureQueueDedupIndex(db);
      const queue = createQueueStore(db);
      const job = queue.pushJob("keyword", 10, "2026-06-11");
      db.prepare("UPDATE amazon_collect_job_queue SET next_attempt_at = ? WHERE id = ?")
        .run("2026-06-11T00:00:30.000Z", job.id);
      writer.exec("BEGIN IMMEDIATE");

      expect(queue.claimNextJob("test-worker", 60_000)).toBeNull();

      writer.exec("COMMIT");
      vi.advanceTimersByTime(30_000);
      const claimed = queue.claimNextJob("test-worker", 60_000)!;
      expect(claimed).toMatchObject({ id: job.id, nextAttemptAt: null });
      writer.exec("BEGIN IMMEDIATE");
      expect(queue.failJob(claimed.id, claimed.leaseOwner, "stale-token", "stale failure", 1)).toBe(false);
      writer.exec("COMMIT");
    } finally {
      vi.useRealTimers();
      writer.close();
      db.close();
      for (const suffix of ["", "-wal", "-shm"]) rmSync(filename + suffix, { force: true });
      rmdirSync(dir);
    }
  });

  it("completes jobs successfully", () => {
    const job = store.pushJob("category", 10, "2026-06-11");
    const claimed = store.claimNextJob("test-worker", 60_000)!;
    
    store.completeJob(claimed.id, claimed.leaseOwner, claimed.leaseToken);
    const finished = store.getJobStatus(job.id)!;
    expect(finished.status).toBe("completed");
    expect(finished.completedAt).not.toBeNull();
  });

  it("handles job failures and retries appropriately", () => {
    const job = store.pushJob("keyword", 99, "2026-06-11");
    const claimed = store.claimNextJob("test-worker", 60_000)!;

    // Max retries = 2. First failure -> should retry (goes back to pending, increments retry_count)
    store.failJob(claimed.id, claimed.leaseOwner, claimed.leaseToken, "Attempt 1 failed", 2);

    const status1 = store.getJobStatus(job.id)!;
    expect(status1.status).toBe("pending");
    expect(status1.retryCount).toBe(1);
    expect(status1.errorMessage).toBe("Attempt 1 failed");
    expect(status1.startedAt).toBeNull();

    // Claim again
    const claimedAgain = store.claimNextJob("test-worker", 60_000)!;
    expect(claimedAgain.id).toBe(job.id);
    expect(claimedAgain.retryCount).toBe(1);

    // Second failure -> reaches max retries, should set status to failed
    store.failJob(claimedAgain.id, claimedAgain.leaseOwner, claimedAgain.leaseToken, "Attempt 2 failed", 2);

    const status2 = store.getJobStatus(job.id)!;
    expect(status2.status).toBe("failed");
    expect(status2.retryCount).toBe(2);
    expect(status2.errorMessage).toBe("Attempt 2 failed");
    expect(status2.completedAt).not.toBeNull();
  });

  it("does not claim a retry before its retry-after delay expires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-11T00:00:00.000Z"));
    try {
      const job = store.pushJob("keyword", 100, "2026-06-11");
      const claimed = store.claimNextJob("test-worker", 60_000)!;

      store.failJob(claimed.id, claimed.leaseOwner, claimed.leaseToken, "rate limited", 3, 30_000);

      expect(store.getJobStatus(job.id)).toMatchObject({
        status: "pending",
        retryCount: 1,
        nextAttemptAt: "2026-06-11T00:00:30.000Z"
      });
      expect(store.claimNextJob("test-worker", 60_000)).toBeNull();

      vi.advanceTimersByTime(30_000);
      expect(store.claimNextJob("test-worker", 60_000)).toMatchObject({ id: job.id, retryCount: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("adds the retry schedule column and claim-order index when opening a legacy queue schema", () => {
    const legacyDb = new DatabaseSync(":memory:");
    legacyDb.exec(`
      CREATE TABLE amazon_collect_job_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        org_id INTEGER NOT NULL DEFAULT 1,
        task_type TEXT NOT NULL,
        target_id INTEGER,
        date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        error_message TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        lease_owner TEXT,
        lease_token TEXT,
        lease_expires_at TEXT
      )
    `);

    try {
      initSchema(legacyDb);
      const columns = legacyDb.prepare("PRAGMA table_info(amazon_collect_job_queue)").all() as Array<{ name: string }>;
      expect(columns.some((column) => column.name === "next_attempt_at")).toBe(true);
      const queue = createQueueStore(legacyDb);
      const job = queue.pushJob("keyword", 42, "2026-06-11");
      expect(queue.claimNextJob("worker", 60_000)?.id).toBe(job.id);
    } finally {
      legacyDb.close();
    }
  });

  describe("getCollectionFreshness", () => {
    it("returns empty entries for all task types when queue is empty", () => {
      const result = store.getCollectionFreshness();
      expect(result).toHaveLength(3);
      expect(result.map((r) => r.taskType).sort()).toEqual(["category", "keyword", "review_voc"]);
      for (const entry of result) {
        expect(entry.lastCompletedAt).toBeNull();
        expect(entry.lastStartedAt).toBeNull();
        expect(entry.lastStatus).toBeNull();
        expect(entry.dataSource).toBeNull();
        expect(entry.lastSyncedAt).toBeNull();
        expect(entry.syncStatus).toBeNull();
        expect(entry.syncError).toBeNull();
        expect(entry.totalJobs).toBe(0);
        expect(entry.failedJobs).toBe(0);
      }
    });

    it("aggregates latest completion and counts per task type", () => {
      // Two completed keyword jobs. lastCompletedAt should reflect the
      // most recent completion timestamp on disk.
      store.pushJob("keyword", 1, "2026-06-01");
      const firstClaim = store.claimNextJob("test-worker", 60_000)!;
      store.completeJob(firstClaim.id, firstClaim.leaseOwner, firstClaim.leaseToken);
      store.pushJob("keyword", 2, "2026-06-02");
      const secondClaim = store.claimNextJob("test-worker", 60_000)!;
      store.completeJob(secondClaim.id, secondClaim.leaseOwner, secondClaim.leaseToken);

      // One pending category job
      store.pushJob("category", 9, "2026-06-01");

      const result = store.getCollectionFreshness();
      const kw = result.find((r) => r.taskType === "keyword")!;
      const cat = result.find((r) => r.taskType === "category")!;

      expect(kw.lastStatus).toBe("completed");
      expect(kw.lastCompletedAt).not.toBeNull();
      // The reported completion must match the actual stored timestamp.
      const stored = store.getJobStatus(2)!.completedAt!;
      expect(kw.lastCompletedAt).toBe(stored);
      expect(kw).toMatchObject({
        dataSource: "amazon_playwright",
        lastSyncedAt: stored,
        syncStatus: "success",
        syncError: null
      });
      expect(kw.totalJobs).toBe(2);
      expect(kw.failedJobs).toBe(0);

      expect(cat.lastStatus).toBe("pending");
      expect(cat.lastCompletedAt).toBeNull();
      expect(cat.syncStatus).toBe("pending");
      expect(cat.totalJobs).toBe(1);
    });

    it("counts failed jobs separately", () => {
      const job = store.pushJob("keyword", 1, "2026-06-01");
      const claimed = store.claimNextJob("test-worker", 60_000)!;
      store.failJob(claimed.id, claimed.leaseOwner, claimed.leaseToken, "boom", 1); // maxRetries=1 → immediate failed

      const result = store.getCollectionFreshness();
      const kw = result.find((r) => r.taskType === "keyword")!;
      expect(kw.failedJobs).toBe(1);
      expect(kw.totalJobs).toBe(1);
      expect(kw.lastStatus).toBe("failed");
      expect(kw.syncStatus).toBe("failed");
      expect(kw.syncError).toBe("boom");
      // The first (newest in scan order) row dictates lastStatus
      expect(job.status).toBeDefined();
    });

    it("returns entries sorted by taskType alphabetically", () => {
      store.pushJob("keyword", 1, "2026-06-01");
      store.pushJob("category", 1, "2026-06-01");
      const result = store.getCollectionFreshness();
      expect(result.map((r) => r.taskType)).toEqual(["category", "keyword", "review_voc"]);
    });
  });

  describe("getQueueStats", () => {
    it("returns zero counts when the queue is empty", () => {
      const stats = store.getQueueStats();
      expect(stats).toEqual({
        pendingCount: 0,
        processingCount: 0,
        completedRecentCount: 0,
        failedRecentCount: 0,
        oldestPendingAgeMs: 0,
        retryBackoffCount: 0,
        nextRetryAt: null
      });
    });

    it("counts pending/processing/completed/failed jobs", () => {
      const a = store.pushJob("keyword", 1, "2026-06-01");
      const b = store.pushJob("category", 1, "2026-06-01");
      const c = store.pushJob("keyword", 2, "2026-06-01");
      const d = store.pushJob("category", 2, "2026-06-01");

      // a: complete
      const completeClaim = store.claimNextJob("test-worker", 60_000)!;
      store.completeJob(completeClaim.id, completeClaim.leaseOwner, completeClaim.leaseToken);
      // b: fail immediately (maxRetries=1)
      const failedClaim = store.claimNextJob("test-worker", 60_000)!;
      store.failJob(failedClaim.id, failedClaim.leaseOwner, failedClaim.leaseToken, "boom", 1);
      // c: claimed (processing) — DON'T complete; should remain processing.
      const cClaim = store.claimNextJob("test-worker", 60_000);
      expect(cClaim?.id).toBe(c.id);
      // d: still pending.

      const stats = store.getQueueStats();
      // Sanity-check the underlying state too.
      expect(store.getJobStatus(a.id)!.status).toBe("completed");
      expect(store.getJobStatus(b.id)!.status).toBe("failed");
      expect(store.getJobStatus(c.id)!.status).toBe("processing");
      expect(store.getJobStatus(d.id)!.status).toBe("pending");

      expect(stats.pendingCount).toBe(1);
      expect(stats.processingCount).toBe(1);
      expect(stats.completedRecentCount).toBe(1);
      expect(stats.failedRecentCount).toBe(1);
      expect(stats.oldestPendingAgeMs).toBeGreaterThanOrEqual(0);
    });

    it("reports the age of the oldest pending job", async () => {
      store.pushJob("keyword", 1, "2026-06-01");
      // Simulate a job that has been waiting a while.
      await new Promise((resolve) => setTimeout(resolve, 25));
      const stats = store.getQueueStats();
      expect(stats.oldestPendingAgeMs).toBeGreaterThanOrEqual(20);
    });

    it("separates future retry backoff from the oldest eligible pending wait", () => {
      const db = new DatabaseSync(":memory:");
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-11T12:00:00.000Z"));
      try {
        initSchema(db);
        const queue = createQueueStore(db);
        const ready = queue.pushJob("keyword", 1, "2026-06-11");
        const later = queue.pushJob("keyword", 2, "2026-06-11");
        const latest = queue.pushJob("keyword", 3, "2026-06-11");
        db.prepare("UPDATE amazon_collect_job_queue SET created_at = ?, next_attempt_at = ? WHERE id = ?")
          .run("2026-06-11T10:00:00.000Z", null, ready.id);
        db.prepare("UPDATE amazon_collect_job_queue SET created_at = ?, next_attempt_at = ? WHERE id = ?")
          .run("2026-06-11T09:00:00.000Z", "2026-06-11T12:30:00.000Z", later.id);
        db.prepare("UPDATE amazon_collect_job_queue SET created_at = ?, next_attempt_at = ? WHERE id = ?")
          .run("2026-06-11T11:00:00.000Z", "2026-06-11T12:15:00.000Z", latest.id);

        expect(queue.getQueueSummary(1)).toEqual([
          expect.objectContaining({
            taskType: "keyword",
            pending: 3,
            oldestPendingMinutes: 120,
            oldestPendingAt: "2026-06-11T10:00:00.000Z",
            retryBackoffCount: 2,
            nextRetryAt: "2026-06-11T12:15:00.000Z"
          })
        ]);
        expect(queue.getQueueStats(1)).toMatchObject({
          pendingCount: 3,
          oldestPendingAgeMs: 2 * 60 * 60 * 1000,
          retryBackoffCount: 2,
          nextRetryAt: "2026-06-11T12:15:00.000Z"
        });

        vi.advanceTimersByTime(30 * 60 * 1000);
        expect(queue.getQueueSummary(1)[0]).toMatchObject({
          oldestPendingMinutes: 210,
          oldestPendingAt: "2026-06-11T09:00:00.000Z",
          retryBackoffCount: 0,
          nextRetryAt: null
        });
      } finally {
        vi.useRealTimers();
        db.close();
      }
    });
  });

  it("scopes queue indicators to the organization and selects latest status by job ID", () => {
    const db = new DatabaseSync(":memory:");
    const completedAt = "2026-06-11T12:00:00.000Z";
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(completedAt));
    try {
      initSchema(db);
      const queue = createQueueStore(db);
      const insert = db.prepare(`INSERT INTO amazon_collect_job_queue
        (org_id, task_type, target_id, date, status, created_at, started_at, completed_at, error_message)
        VALUES (?, 'keyword', ?, '2026-06-11', ?, ?, ?, ?, ?)`);
      insert.run(1, 1, "completed", completedAt, completedAt, completedAt, null);
      insert.run(1, 2, "pending", "2026-06-11T11:59:00.000Z", null, null, null);
      insert.run(2, 2, "pending", "2026-06-11T11:00:00.000Z", null, null, null);
      insert.run(2, 3, "failed", completedAt, completedAt, completedAt, "fixture error");

      const keywordFreshness = (orgId?: number) => queue.getCollectionFreshness(orgId)
        .find((entry) => entry.taskType === "keyword");
      expect(keywordFreshness(1)).toMatchObject({
        lastCompletedAt: completedAt, lastStartedAt: completedAt, lastStatus: "pending",
        syncError: null, totalJobs: 2, failedJobs: 0
      });
      expect(keywordFreshness()).toMatchObject({
        lastStatus: "failed", syncError: "fixture error", totalJobs: 4, failedJobs: 1
      });
      expect(keywordFreshness(3)).toMatchObject({ lastStatus: null, totalJobs: 0 });
      expect(queue.getQueueStats(1)).toEqual({
        pendingCount: 1, processingCount: 0, completedRecentCount: 1, failedRecentCount: 0,
        oldestPendingAgeMs: 60_000, retryBackoffCount: 0, nextRetryAt: null
      });
      expect(queue.getQueueStats().oldestPendingAgeMs).toBe(3_600_000);
    } finally {
      clock.mockRestore();
      db.close();
    }
  });

  describe("lease recovery", () => {
    it("returns an empty list when nothing is stuck", () => {
      expect(store.recoverStuckJobs("reason")).toEqual([]);
    });

    it("recovers at most 100 execution leases and leaves legacy rows for startup recovery", () => {
      const db = new DatabaseSync(":memory:");
      try {
        initSchema(db);
        const queue = createQueueStore(db);
        const insert = db.prepare(`INSERT INTO amazon_collect_job_queue
          (task_type, target_id, date, status, created_at, started_at, retry_count, lease_owner, lease_token, lease_expires_at)
          VALUES ('keyword', ?, '2026-06-11', 'processing', '2026-06-11', '2026-06-11', ?, 'worker', ?, ?)`);
        const expired = "2000-01-01T00:00:00.000Z";
        const legacy = Number(insert.run(0, 0, null, expired).lastInsertRowid);
        const ids = Array.from({ length: 101 }, (_, index) =>
          Number(insert.run(index + 1, index === 0 ? 1 : 0, `lease-${index}`, expired).lastInsertRowid));
        const live = Number(insert.run(102, 0, "live", "2099-01-01T00:00:00.000Z").lastInsertRowid);
        const blankExpiry = Number(insert.run(103, 0, "blank-expiry", "").lastInsertRowid);

        expect(queue.recoverExpiredJobLeases(2)).toEqual(ids.slice(0, 100));
        expect(queue.getJobStatus(ids[0])).toMatchObject({ status: "failed", retryCount: 2, startedAt: "2026-06-11" });
        expect(queue.getJobStatus(ids[1])).toMatchObject({ status: "pending", retryCount: 1, startedAt: null });
        expect(queue.recoverExpiredJobLeases(2)).toEqual(ids.slice(100));
        expect(queue.recoverExpiredJobLeases(2)).toEqual([]);
        expect(queue.getJobStatus(live)?.status).toBe("processing");
        expect(queue.getJobStatus(blankExpiry)?.status).toBe("processing");
        expect(queue.getJobStatus(legacy)?.status).toBe("processing");
        expect(queue.recoverStuckJobs("Legacy recovery")).toEqual([legacy]);
        expect(queue.getJobStatus(legacy)).toMatchObject({ status: "failed", retryCount: 0, errorMessage: "Legacy recovery" });
      } finally {
        db.close();
      }
    });

    it("recovers expired leases so another worker can resume", async () => {
      const a = store.pushJob("keyword", 1, "2026-06-01");
      const b = store.pushJob("category", 1, "2026-06-01");

      // a is claimed → processing
      store.claimNextJob("test-worker", 1);
      // b is claimed → processing
      store.claimNextJob("test-worker", 1);

      expect(store.getJobStatus(a.id)!.status).toBe("processing");
      expect(store.getJobStatus(b.id)!.status).toBe("processing");

      await new Promise((resolve) => setTimeout(resolve, 5));
      const recovered = store.recoverExpiredJobLeases(1);
      expect(recovered.sort()).toEqual([a.id, b.id].sort());

      const aAfter = store.getJobStatus(a.id)!;
      const bAfter = store.getJobStatus(b.id)!;
      expect(aAfter.status).toBe("failed");
      expect(aAfter.retryCount).toBe(1);
      expect(aAfter.errorMessage).toBe("任务租约已过期，已自动回收");
      expect(aAfter.completedAt).not.toBeNull();
      expect(bAfter.status).toBe("failed");
      expect(bAfter.retryCount).toBe(1);
      expect(bAfter.errorMessage).toBe("任务租约已过期，已自动回收");
    });

    it("does not touch already completed or failed jobs", () => {
      const a = store.pushJob("keyword", 1, "2026-06-01");
      const completedClaim = store.claimNextJob("test-worker", 60_000)!;
      store.completeJob(completedClaim.id, completedClaim.leaseOwner, completedClaim.leaseToken);
      const completedError = store.getJobStatus(a.id)!.errorMessage;
      const completedAt = store.getJobStatus(a.id)!.completedAt;

      // a stays 'completed', nothing stuck.
      expect(store.recoverExpiredJobLeases(1)).toEqual([]);
      const after = store.getJobStatus(a.id)!;
      expect(after.status).toBe("completed");
      expect(after.errorMessage).toBe(completedError);
      expect(after.completedAt).toBe(completedAt);
    });

    it("prevents an expired lease holder from settling a re-claimed job", async () => {
      const job = store.pushJob("keyword", 1, "2026-06-01");
      const firstLease = store.claimNextJob("first-worker", 1)!;

      try {
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(store.failJob(firstLease.id, firstLease.leaseOwner, firstLease.leaseToken, "expired lease", 2)).toBe(false);
        expect(store.recoverExpiredJobLeases(2)).toEqual([job.id]);

        const recovered = store.getJobStatus(job.id)!;
        expect(recovered.status).toBe("pending");
        expect(recovered.nextAttemptAt).toEqual(expect.any(String));
        expect(store.claimNextJob("second-worker", 60_000)).toBeNull();

        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.parse(recovered.nextAttemptAt!) + 100);
        const secondLease = store.claimNextJob("second-worker", 60_000)!;
        expect(secondLease.id).toBe(job.id);
        expect(secondLease.leaseToken).not.toBe(firstLease.leaseToken);
        expect(store.failJob(firstLease.id, firstLease.leaseOwner, firstLease.leaseToken, "old lease", 2)).toBe(false);
        expect(store.getJobStatus(job.id)).toMatchObject({ status: "processing", retryCount: 1 });
        expect(store.completeJob(firstLease.id, firstLease.leaseOwner, firstLease.leaseToken)).toBe(false);
        expect(store.completeJob(secondLease.id, secondLease.leaseOwner, secondLease.leaseToken)).toBe(true);
        expect(store.getJobStatus(job.id)?.status).toBe("completed");
      } finally {
        vi.useRealTimers();
      }
    });

    it("staggers next_attempt_at across 1-5 seconds when recovering multiple expired leases", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
        const jobs = Array.from({ length: 6 }, (_, index) => store.pushJob("keyword", index + 1, "2026-06-01"));
        for (let index = 0; index < jobs.length; index += 1) {
          store.claimNextJob(`worker-${index}`, 1);
        }

        vi.setSystemTime(new Date("2026-06-01T12:00:01.000Z"));
        const baseMs = Date.now();
        const recovered = store.recoverExpiredJobLeases(3);
        expect(recovered).toEqual(jobs.map((job) => job.id));

        const delays = jobs.map((job) => {
          const nextAttemptAt = store.getJobStatus(job.id)?.nextAttemptAt;
          expect(nextAttemptAt).toBeTruthy();
          return Date.parse(nextAttemptAt!) - baseMs;
        });
        expect(delays).toEqual([1_000, 2_000, 3_000, 4_000, 5_000, 1_000]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not recover a lease renewed while another lease expires", async () => {
      const expiredJob = store.pushJob("keyword", 1, "2026-06-01");
      const renewedJob = store.pushJob("category", 1, "2026-06-01");
      const expiredLease = store.claimNextJob("test-worker", 1)!;
      const renewedLease = store.claimNextJob("test-worker", 1_000)!;

      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(store.renewJobLease(renewedJob.id, renewedLease.leaseOwner, renewedLease.leaseToken, 60_000)).toBe(true);

      expect(store.recoverExpiredJobLeases(1)).toEqual([expiredJob.id]);
      expect(store.getJobStatus(expiredJob.id)?.status).toBe("failed");
      expect(store.getJobStatus(renewedJob.id)?.status).toBe("processing");
      expect(store.isJobLeaseActive(renewedJob.id, renewedLease.leaseOwner, renewedLease.leaseToken)).toBe(true);
      expect(store.completeJob(expiredLease.id, expiredLease.leaseOwner, expiredLease.leaseToken)).toBe(false);
    });
  });

  describe("job operations and pagination", () => {
    it("cancels pending/processing jobs and prevents a late lease completion", () => {
      const pending = store.pushJob("keyword", 1, "2026-06-11");
      expect(store.cancelJob(pending.id, 1)).toMatchObject({ status: "cancelled", errorMessage: "用户取消采集任务" });
      const processing = store.pushJob("keyword", 2, "2026-06-11");
      const claimed = store.claimNextJob("worker", 60_000)!;
      expect(store.cancelJob(claimed.id, 1)?.status).toBe("cancelled");
      expect(store.completeJob(claimed.id, claimed.leaseOwner, claimed.leaseToken)).toBe(false);
      expect(store.isJobLeaseActive(claimed.id, claimed.leaseOwner, claimed.leaseToken)).toBe(false);
      expect(store.claimNextJob("worker", 60_000)).toBeNull();
    });

    it("retries terminal jobs as a new audit row without crossing organizations", () => {
      const failed = store.pushJob("keyword", 42, "2026-06-11", 1, { forceRefresh: true });
      const claimed = store.claimNextJob("worker", 60_000)!;
      store.failJob(claimed.id, claimed.leaseOwner, claimed.leaseToken, "terminal", 1);
      const retried = store.retryJob(failed.id, 1)!;
      expect(retried.id).not.toBe(failed.id);
      expect(retried).toMatchObject({ status: "pending", targetId: 42, forceRefresh: true });
      expect(store.getJobStatus(failed.id)).toMatchObject({ status: "failed", errorMessage: "terminal" });
      expect(store.retryJob(retried.id, 1)).toBeNull();
      expect(store.cancelJob(retried.id, 999)).toBeNull();
      expect(store.retryJob(retried.id, 999)).toBeNull();
    });

    it("filters, searches, sorts and counts the real page window", () => {
      for (let id = 1; id <= 25; id += 1) store.pushJob(id === 25 ? "category" : "keyword", id, "2026-06-11");
      const terminal = store.pushJob("keyword", 99, "2026-06-11");
      const claimed = store.claimNextJob("worker", 60_000)!;
      store.failJob(claimed.id, claimed.leaseOwner, claimed.leaseToken, "needle failure", 1);
      const page = store.listJobsPage({ orgId: 1, limit: 10, offset: 20 });
      expect(page.total).toBe(26);
      expect(page.jobs).toHaveLength(6);
      expect(store.listJobsPage({ orgId: 1, taskType: "category", limit: 10 }).total).toBe(1);
      expect(store.listJobsPage({ orgId: 1, status: "failed", sort: "failures", limit: 10 }).jobs[0].errorMessage).toBe("needle failure");
      const prioritized = store.listJobsPage({ orgId: 1, sort: "failures", limit: 2 });
      expect(prioritized.jobs.map((job) => job.id)).toEqual([claimed.id, terminal.id]);
      const afterFailure = store.listJobsPage({ orgId: 1, sort: "failures", limit: 1, offset: 1 });
      expect(afterFailure.jobs.map((job) => job.id)).toEqual([terminal.id]);
      expect(afterFailure.total).toBe(26);
      expect(store.listJobsPage({ orgId: 1, query: "NEEDLE", limit: 10 }).total).toBe(1);
      expect(store.listJobsPage({ orgId: 1, query: "99", limit: 10 }).jobs.map((job) => job.targetId)).toContain(99);
      expect(store.listJobsPage({ orgId: 999, limit: 10 }).total).toBe(0);
    });
  });
});
