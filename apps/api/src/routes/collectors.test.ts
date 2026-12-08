import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isoDate } from "@amazon-monitor/shared";
import { resetCollectionBreakers, recordCollectionBlocked } from "../collect-breaker.js";
import { createApiApp } from "../server.js";
import { createStore, initSchema } from "../store.js";
import type { WorkerHeartbeatWithRuntimeInput } from "../store/worker-store.js";
import { resetReviewCollectionCircuitBreaker } from "../review-voc-pipeline.js";
import { workerSpawnOptions } from "./collectors.js";
import { restartWorkerInProcess } from "../worker.js";
import { recordDetailCacheMiss, resetDetailCacheStats } from "../amazon/detail-cache-stats.js";

vi.mock("../worker.js", () => ({ restartWorkerInProcess: vi.fn() }));

afterEach(() => {
  delete process.env.AMAZON_MONITOR_API_KEY;
  delete process.env.RUN_WORKER;
  resetCollectionBreakers();
  resetReviewCollectionCircuitBreaker();
  resetDetailCacheStats();
  vi.mocked(restartWorkerInProcess).mockReset();
});

describe("worker restart process", () => {
  it("hides the console window when the worker is respawned", () => {
    const options = workerSpawnOptions();
    // windowsHide maps to CREATE_NO_WINDOW on Windows: without it every
    // restart opens a black console that stays open with the worker.
    expect(options.windowsHide).toBe(true);
    expect(options.detached).toBe(true);
    expect(options.stdio).toBe("ignore");
    expect(options.shell).toBe(true);
  });

  it("uses the in-process lifecycle instead of killing the API heartbeat PID", async () => {
    process.env.RUN_WORKER = "true";
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    vi.mocked(restartWorkerInProcess).mockResolvedValue({ workerId: "embedded-restarted", interruptedJobIds: [7] });

    const restarted = await api.post("/api/collectors/worker-restart").expect(202);

    expect(restartWorkerInProcess).toHaveBeenCalledWith(store);
    expect(restarted.body).toMatchObject({
      started: true,
      pid: process.pid,
      mode: "in_process",
      workerId: "embedded-restarted",
      interruptedJobIds: [7]
    });
    db.close();
  });
});

describe("collector routes", () => {
  it("queues enabled targets and exposes jobs, logs, freshness, and health", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({
      keyword: "countertop ice maker",
      marketplace: "amazon.com",
      crawlPages: 1,
      status: "enabled"
    });
    const category = store.createCategoryMonitor({
      name: "Ice Makers",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/home-garden/2399939011",
      crawlTopN: 100,
      status: "enabled"
    });
    store.insertTaskLog({
      taskType: "keyword",
      keywordId: keyword.id,
      keyword: keyword.keyword,
      marketplace: keyword.marketplace,
      status: "success",
      startTime: "2026-07-10T01:00:00.000Z",
      endTime: "2026-07-10T01:01:00.000Z",
      pageCount: 1,
      successCount: 12,
      failCount: 0,
      errorMessage: null,
      retryCount: 0,
      listMs: 1_300,
      detailMs: 23_000,
      cardCount: 16,
      detailCount: 16
    });
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const run = await api
      .post("/api/collectors/run")
      .send({ taskType: "all", date: "2026-07-10", confirmHistoricalDate: true })
      .expect(202);

    expect(run.body).toHaveLength(2);
    expect(run.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskType: "keyword", targetId: keyword.id, status: "pending" }),
      expect.objectContaining({ taskType: "category", targetId: category.id, status: "pending" })
    ]));

    const jobs = await api.get("/api/collectors/jobs?limit=20").expect(200);
    expect(jobs.body).toHaveLength(2);
    await api.get(`/api/collectors/jobs/${jobs.body[0].id}`).expect(200);
    await api.get("/api/collectors/jobs/99999").expect(404);

    const logs = await api.get("/api/collectors/logs").expect(200);
    expect(logs.body).toEqual([
      expect.objectContaining({
        keyword: keyword.keyword,
        status: "success",
        // Phase split is persisted and exposed, so the operators can see how much
        // of a job went to SERP pages vs detail pages.
        listMs: 1_300,
        detailMs: 23_000,
        cardCount: 16,
        detailCount: 16
      })
    ]);

    const logPage = await api.get("/api/collectors/logs/page?limit=1&offset=0").expect(200);
    expect(logPage.body).toMatchObject({
      total: 1,
      limit: 1,
      offset: 0,
      logs: [expect.objectContaining({ keyword: keyword.keyword, status: "success" })]
    });

    const freshness = await api.get("/api/collectors/freshness").expect(200);
    expect(freshness.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskType: "keyword", totalJobs: 1 }),
      expect.objectContaining({ taskType: "category", totalJobs: 1 })
    ]));

    const queueStats = await api.get("/api/collectors/queue-stats").expect(200);
    expect(queueStats.body).toMatchObject({ pendingCount: 2, processingCount: 0 });
    const workerStatus = await api.get("/api/collectors/worker-status").expect(200);
    expect(workerStatus.body).toMatchObject({ offline: true });
  });

  it("supports a single target and rejects ambiguous or unavailable targets", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const enabled = store.createKeyword({
      keyword: "portable ice maker",
      marketplace: "amazon.com",
      crawlPages: 1,
      status: "enabled"
    });
    const disabled = store.createKeyword({
      keyword: "disabled keyword",
      marketplace: "amazon.com",
      crawlPages: 1,
      status: "disabled"
    });
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const targetedRun = await api
      .post("/api/collectors/run")
      .send({ taskType: "keyword", targetId: enabled.id, date: "2026-07-10", confirmHistoricalDate: true })
      .expect(202);
    expect(targetedRun.body).toEqual([expect.objectContaining({ targetId: enabled.id })]);

    await api
      .post("/api/collectors/run")
      .send({ taskType: "all", targetId: enabled.id })
      .expect(400);
    await api
      .post("/api/collectors/run")
      .send({ taskType: "keyword", targetId: disabled.id })
      .expect(409);
    await api
      .post("/api/collectors/run")
      .send({ taskType: "category", targetId: 99999 })
      .expect(404);
  });

  it("requires historical confirmation and rejects future dates on every collection route", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({
      keyword: "date guarded keyword",
      marketplace: "amazon.com",
      crawlPages: 1,
      status: "enabled"
    });
    const category = store.createCategoryMonitor({
      name: "Date Guarded Category",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/date-guarded",
      crawlTopN: 20,
      status: "enabled"
    });
    const today = isoDate();
    const historical = new Date(Date.parse(`${today}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);
    const future = new Date(Date.parse(`${today}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
    const routes = [
      { path: "/api/collect/run", body: { keywordId: keyword.id } },
      { path: "/api/collectors/run", body: { taskType: "keyword", targetId: keyword.id } },
      { path: "/api/categories/collect/run", body: {} },
      { path: `/api/categories/${category.id}/collect`, body: {} }
    ];

    // The shared collect limiter is intentionally small; use a fresh app per
    // route so this contract test exercises validation rather than rate limits.
    for (const route of routes) {
      const api = request.agent(createApiApp(store));
      await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
      const unconfirmed = await api.post(route.path).send({ ...route.body, date: historical }).expect(409);
      expect(unconfirmed.body.message).toContain("confirmHistoricalDate");
      await api.post(route.path).send({ ...route.body, date: future }).expect(400);
      await api.post(route.path).send({ ...route.body, date: historical, confirmHistoricalDate: true }).expect(202);
    }
    const invalidApi = request.agent(createApiApp(store));
    await invalidApi.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    await invalidApi.post("/api/collect/run").send({ keywordId: keyword.id, date: "2026-02-30", confirmHistoricalDate: true }).expect(400);
    expect(store.listJobs(100, 0, 1)).toHaveLength(2);
    db.close();
  });

  it("queues review VOC jobs for active products with an ASIN", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const withAsin = store.createProduct({
      orgId: 1,
      marketplace: "amazon.com",
      sku: "SKU-REVIEW-1",
      asin: "B0REVIEW01",
      title: "Review product",
      status: "active"
    });
    store.createProduct({
      orgId: 1,
      marketplace: "amazon.com",
      sku: "SKU-REVIEW-2",
      asin: "",
      title: "No ASIN product",
      status: "active"
    });
    store.createProduct({
      orgId: 1,
      marketplace: "amazon.com",
      sku: "SKU-REVIEW-3",
      asin: "B0REVIEW03",
      title: "Paused product",
      status: "paused"
    });
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const run = await api
      .post("/api/collectors/run")
      .send({ taskType: "review_voc", date: "2026-07-10", confirmHistoricalDate: true })
      .expect(202);
    expect(run.body).toEqual([expect.objectContaining({ taskType: "review_voc", targetId: withAsin.id, status: "pending" })]);

    const targeted = await api
      .post("/api/collectors/run")
      .send({ taskType: "review_voc", targetId: withAsin.id, date: "2026-07-10", confirmHistoricalDate: true })
      .expect(202);
    expect(targeted.body).toEqual([expect.objectContaining({ taskType: "review_voc", targetId: withAsin.id })]);

    await api.post("/api/collectors/run").send({ taskType: "review_voc", targetId: 99999 }).expect(404);
  });
  it("aligns collection route access with the shared capability matrix", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({
      keyword: "collection capability keyword",
      marketplace: "amazon.com",
      crawlPages: 1,
      status: "enabled"
    });
    const category = store.createCategoryMonitor({
      name: "Collection Capability Category",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/collection-capability",
      crawlTopN: 100,
      status: "enabled"
    });
    const users = [
      { username: "collection-admin", password: "Admin123!", role: "admin", allowed: true },
      { username: "collection-manager", password: "Manager123!", role: "manager", allowed: true },
      { username: "collection-operator", password: "Operator123!", role: "operator", allowed: true },
      { username: "collection-viewer", password: "Viewer123!", role: "viewer", allowed: false }
    ] as const;
    for (const user of users) {
      store.createUser({ orgId: 1, ...user });
    }

    for (const user of users) {
      const api = request.agent(createApiApp(store));
      await api.post("/api/auth/login").send({ username: user.username, password: user.password }).expect(200);

      const expectedStatus = user.allowed ? 202 : 403;
      await api.post("/api/collect/run").send({ keywordId: keyword.id, date: "2026-07-11", confirmHistoricalDate: true }).expect(expectedStatus);
      await api.post("/api/collectors/run").send({ taskType: "keyword", targetId: keyword.id, date: "2026-07-11", confirmHistoricalDate: true }).expect(expectedStatus);
      await api.post("/api/categories/collect/run").send({ date: "2026-07-11", confirmHistoricalDate: true }).expect(expectedStatus);
      await api.post(`/api/categories/${category.id}/collect`).send({ date: "2026-07-11", confirmHistoricalDate: true }).expect(expectedStatus);

      if (user.role === "manager" || user.role === "operator") {
        await api.post("/api/collectors/worker-restart").expect(403);
      }
    }
  });

  it("reports per-day list/detail timings for the performance trend", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({
      keyword: "countertop ice maker",
      marketplace: "amazon.com",
      crawlPages: 1,
      status: "enabled"
    });
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
    const log = (date: string, listMs: number | null, detailMs: number | null) => ({
      taskType: "keyword_collect",
      keywordId: keyword.id,
      keyword: keyword.keyword,
      marketplace: keyword.marketplace,
      status: "success" as const,
      startTime: `${date}T01:00:00.000Z`,
      endTime: `${date}T01:01:00.000Z`,
      pageCount: 1,
      successCount: 16,
      failCount: 0,
      errorMessage: null,
      retryCount: 0,
      listMs,
      detailMs,
      cardCount: 16,
      detailCount: 16
    });
    store.insertTaskLog(log(day(0), 1_200, 20_000));
    store.insertTaskLog(log(day(1), 1_600, 24_000));
    // Logs without phase timings (older rows) must not skew the averages.
    store.insertTaskLog({ ...log(day(0), null, null) });

    const trend = await api.get("/api/collectors/duration-trend?days=7").expect(200);

    expect(trend.body.days).toBe(7);
    expect(trend.body.points).toEqual([
      { date: day(1), jobCount: 1, avgListMs: 1_600, avgDetailMs: 24_000 },
      { date: day(0), jobCount: 1, avgListMs: 1_200, avgDetailMs: 20_000 }
    ]);
  });

  it("queues competitor review jobs only on explicit request", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const competitor = store.createManualCompetitor(
      { asin: "B0QUEUE001", marketplace: "amazon.com", title: "Queued Competitor", brand: "Acme" },
      1
    );
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const run = await api
      .post("/api/collectors/run")
      .send({ taskType: "competitor_voc", date: "2026-12-02", confirmHistoricalDate: true })
      .expect(202);
    expect(run.body).toEqual([
      expect.objectContaining({ taskType: "competitor_voc", targetId: competitor.id, status: "pending" })
    ]);

    // "all" must not silently spend review-page visits on competitors.
    const all = await api.post("/api/collectors/run").send({ taskType: "all", date: "2026-12-02", confirmHistoricalDate: true }).expect(202);
    expect(all.body.some((job: { taskType: string }) => job.taskType === "competitor_voc")).toBe(false);

    // An unknown competitor target is rejected before it reaches the queue.
    await api
      .post("/api/collectors/run")
      .send({ taskType: "competitor_voc", targetId: 9999, date: "2026-12-02", confirmHistoricalDate: true })
      .expect(404);

    db.close();
  });

  it("exposes the detail-page retry memory for cooling-down ASINs", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const future = new Date(Date.now() + 3_600_000).toISOString();
    store.recordDetailFailure({ orgId: 1, marketplace: "amazon.com", asin: "B0COOL0001", error: "timeout", nextRetryAt: future });
    store.recordDetailFailure({ orgId: 1, marketplace: "amazon.com", asin: "B0COOL0002", error: "still failing" });

    const all = await api.get("/api/collectors/detail-retries?limit=10").expect(200);
    expect(all.body.states.map((row: { asin: string }) => row.asin).sort()).toEqual(["B0COOL0001", "B0COOL0002"]);

    const cooling = await api.get("/api/collectors/detail-retries?limit=10&coolingDownOnly=true").expect(200);
    expect(cooling.body.coolingDownOnly).toBe(true);
    expect(cooling.body.states).toEqual([
      expect.objectContaining({ asin: "B0COOL0001", consecutiveFailures: 1, nextRetryAt: future })
    ]);

    // Releasing the cooldown is an explicit operator action (manage_collection).
    await api.delete("/api/collectors/detail-retries/B0COOL0001?marketplace=amazon.com").expect(204);
    const afterRelease = await api.get("/api/collectors/detail-retries?limit=10&coolingDownOnly=true").expect(200);
    expect(afterRelease.body.states).toEqual([]);
    expect(store.getDetailRetryState(1, "amazon.com", "B0COOL0001")).toBeNull();
    await api.delete("/api/collectors/detail-retries/NOTANASIN?marketplace=amazon.com").expect(400);
    await api.delete("/api/collectors/detail-retries/B0COOL0001").expect(400);

    db.close();
  });

  it("aggregates the critical-pass trigger rate by marketplace", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const today = new Date().toISOString();
    for (const [index, critical] of [true, false, true].entries()) {
      const helpful = index === 2;
      store.insertTaskLog({
        orgId: 1,
        taskType: "review_voc_collect",
        keywordId: null,
        keyword: `SKU-${index}`,
        marketplace: "amazon.com",
        status: "success",
        startTime: today,
        endTime: today,
        pageCount: critical ? 2 : 1,
        successCount: 5,
        failCount: 0,
        errorMessage: null,
        retryCount: 0,
        criticalPageCount: critical ? 1 : null,
        criticalReviewCount: critical ? 4 : null,
        helpfulPageCount: helpful ? 1 : null,
        helpfulReviewCount: helpful ? 2 : null
      });
    }
    store.insertTaskLog({
      orgId: 1,
      taskType: "review_voc_collect",
      keywordId: null,
      keyword: "SKU-de",
      marketplace: "amazon.de",
      status: "success",
      startTime: today,
      endTime: today,
      pageCount: 1,
      successCount: 3,
      failCount: 0,
      errorMessage: null,
      retryCount: 0,
      criticalPageCount: null,
      criticalReviewCount: null
    });

    const response = await api.get("/api/collectors/review-critical-stats?days=30").expect(200);
    expect(response.body.days).toBe(30);
    expect(response.body.stats).toEqual([
      expect.objectContaining({
        marketplace: "amazon.com",
        jobCount: 3,
        criticalJobCount: 2,
        criticalReviewCount: 8,
        helpfulJobCount: 1,
        helpfulReviewCount: 2
      }),
      expect.objectContaining({ marketplace: "amazon.de", jobCount: 1, criticalJobCount: 0 })
    ]);

    db.close();
  });

  it("summarises recent failures by task type and error message", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const now = new Date().toISOString();
    const log = (overrides: Record<string, unknown>) => store.insertTaskLog({
      orgId: 1,
      taskType: "keyword_collect",
      keywordId: null,
      keyword: "ice maker",
      marketplace: "amazon.com",
      status: "success",
      startTime: now,
      endTime: now,
      pageCount: 1,
      successCount: 16,
      failCount: 0,
      errorMessage: null,
      retryCount: 0,
      ...overrides
    } as Parameters<typeof store.insertTaskLog>[0]);
    log({});
    log({ status: "failed", failCount: 1, errorMessage: "Amazon blocked search collection" });
    log({ status: "failed", failCount: 1, errorMessage: "Amazon blocked search collection" });
    log({ taskType: "category_collect", keyword: "Ice Makers", status: "failed", failCount: 1, errorMessage: "Best Sellers count below Top N" });
    // Only the ASIN differs: the summary must group these into one bucket.
    log({ status: "failed", failCount: 1, errorMessage: "Detail rank collection failed for ASIN B0ABC12345" });
    log({ status: "failed", failCount: 1, errorMessage: "Detail rank collection failed for ASIN B0XYZ98765" });

    const response = await api.get("/api/collectors/failure-summary?days=7").expect(200);

    expect(response.body.days).toBe(7);
    expect(response.body.byType).toEqual([
      expect.objectContaining({ taskType: "keyword_collect", totalJobs: 5, failedJobs: 4 }),
      expect.objectContaining({ taskType: "category_collect", totalJobs: 1, failedJobs: 1 })
    ]);
    const today = now.slice(0, 10);
    expect(response.body.daily).toEqual([{ date: today, totalJobs: 6, failedJobs: 5 }]);
    expect(response.body.topErrors[0]).toMatchObject({
      taskType: "keyword_collect",
      message: "Detail rank collection failed for ASIN <asin>",
      count: 2
    });
    expect(response.body.topErrors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskType: "keyword_collect", message: "Amazon blocked search collection", count: 2 })
      ])
    );
    expect(response.body.topErrors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskType: "category_collect", message: "Best Sellers count below Top N", count: 1 })
      ])
    );

    db.close();
  });

  it("exposes the shared browser pool counters", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const response = await api.get("/api/collectors/browser-pool").expect(200);
    expect(response.body).toEqual({
      launches: expect.any(Number),
      reuses: expect.any(Number),
      concurrentPeak: expect.any(Number),
      activeLeases: expect.any(Number),
      idleCloses: expect.any(Number),
      breakers: expect.any(Array),
      pacers: expect.objectContaining({
        search: expect.any(Object),
        category: expect.any(Object),
        detail: expect.any(Object),
        review: expect.any(Object)
      }),
      source: "local",
      snapshotAt: null,
      // Proxy-pool diagnostics: how often a launch had to fall back to a direct connection.
      proxy: expect.objectContaining({
        configuredStaticProxies: expect.any(Number),
        activeStaticProxies: expect.any(Number),
        coolingDownStaticProxies: expect.any(Number),
        maxFailures: expect.any(Number),
        dynamicApiConfigured: expect.any(Boolean),
        dynamicApiFailureCount: expect.any(Number),
        directConnectionRequests: expect.any(Number),
        exhaustedEvents: expect.any(Number),
        failClosed: expect.any(Boolean)
      })
    });
    expect(response.body.activeLeases).toBeGreaterThanOrEqual(0);

    db.close();
  });
  it("summarises BSR snapshot quality for the window", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const today = new Date().toISOString().slice(0, 10);
    const categories = ["Ice Makers", "Blenders", "Grills"].map((name) =>
      store.createCategoryMonitor({
        name,
        marketplace: "amazon.com",
        categoryUrl: `https://www.amazon.com/Best-Sellers/zgbs/home-garden/${encodeURIComponent(name)}`,
        crawlTopN: 100
      })
    );
    const quality = (index: number, status: "ok" | "partial" | "empty") => {
      const category = categories[index];
      store.recordBsrSnapshotQuality({
        snapshotDate: today,
        sourceType: "category_bestseller",
        sourceId: category.id,
        sourceName: category.name,
        marketplace: "amazon.com",
        category: category.name,
        expectedCount: 100,
        actualCount: status === "ok" ? 100 : 90,
        uniqueAsinCount: status === "ok" ? 100 : 90,
        uniqueRankCount: status === "ok" ? 100 : 90,
        minRank: 1,
        maxRank: status === "ok" ? 100 : 90,
        qualityStatus: status,
        issue: status === "ok" ? null : "Missing ranks"
      });
    };
    quality(0, "ok");
    quality(1, "ok");
    quality(2, "partial");

    const response = await api.get("/api/collectors/bsr-quality-summary?days=7").expect(200);
    expect(response.body).toEqual({ days: 7, ok: 2, partial: 1, empty: 0, total: 3 });

    db.close();
  });

  it("lists the concrete category gaps behind the quality summary", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const today = new Date().toISOString().slice(0, 10);
    const category = store.createCategoryMonitor({
      name: "Ice Makers",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/home-garden/1",
      crawlTopN: 100
    });
    store.recordBsrSnapshotQuality({
      snapshotDate: today,
      sourceType: "category_bestseller",
      sourceId: category.id,
      sourceName: category.name,
      marketplace: "amazon.com",
      category: category.name,
      expectedCount: 100,
      actualCount: 90,
      uniqueAsinCount: 90,
      uniqueRankCount: 90,
      minRank: 1,
      maxRank: 90,
      qualityStatus: "partial",
      issue: "Missing ranks: 91-100"
    });

    const response = await api.get("/api/collectors/bsr-quality-issues?days=7").expect(200);
    expect(response.body.days).toBe(7);
    expect(response.body.rows).toEqual([
      expect.objectContaining({
        category: "Ice Makers",
        qualityStatus: "partial",
        issue: "Missing ranks: 91-100",
        actualCount: 90,
        expectedCount: 100
      })
    ]);

    db.close();
  });

  it("summarises keyword coverage and partial runs", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const now = new Date().toISOString();
    const log = (errorMessage: string | null) => store.insertTaskLog({
      orgId: 1,
      taskType: "keyword_collect",
      keywordId: null,
      keyword: "ice maker",
      marketplace: "amazon.com",
      status: "success",
      startTime: now,
      endTime: now,
      pageCount: 2,
      successCount: 16,
      failCount: 0,
      errorMessage,
      retryCount: 0
    });
    log(null);
    log("Partial collection: 1/3 pages (job time budget exhausted)");

    const response = await api.get("/api/collectors/keyword-coverage?days=7").expect(200);
    expect(response.body).toEqual({
      days: 7,
      jobs: 2,
      partialJobs: 1,
      partialRate: 50,
      topKeywords: [{ keyword: "ice maker", partialJobs: 1 }]
    });

    db.close();
  });

  it("filters /limits to the requested groups", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const response = await api.get("/api/collectors/limits?groups=worker,thresholds").expect(200);
    expect(Object.keys(response.body).sort()).toEqual(["thresholds", "worker"]);

    const none = await api.get("/api/collectors/limits?groups=unknown").expect(200);
    expect(none.body).toEqual({});

    db.close();
  });

  it("prunes task logs older than the retention window", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const insertLog = (startTime: string) => store.insertTaskLog({
      orgId: 1,
      taskType: "keyword_collect",
      keywordId: null,
      keyword: "ice maker",
      marketplace: "amazon.com",
      status: "success",
      startTime,
      endTime: startTime,
      pageCount: 1,
      successCount: 16,
      failCount: 0,
      errorMessage: null,
      retryCount: 0
    });
    insertLog("2025-01-01T00:00:00.000Z");
    insertLog(new Date().toISOString());

    const response = await api.post("/api/collectors/task-logs/prune?days=30").expect(200);
    expect(response.body).toEqual({ days: 30, deleted: 1 });
    expect(store.listTaskLogs(10)).toHaveLength(1);

    db.close();
  });

  it("prunes old collector screenshots and reports freed bytes", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const response = await api.post("/api/collectors/screenshots/prune?days=14").expect(200);
    expect(response.body).toEqual({
      days: 14,
      deleted: expect.any(Number),
      freedBytes: expect.any(Number)
    });

    db.close();
  });

  it("exposes the detail-page cache counters", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const response = await api.get("/api/collectors/detail-cache").expect(200);
    expect(response.body).toMatchObject({
      hits: expect.any(Number),
      misses: expect.any(Number),
      bySource: {
        keyword: { hits: expect.any(Number), misses: expect.any(Number) },
        category: { hits: expect.any(Number), misses: expect.any(Number) }
      }
    });
    expect(response.body.hits).toBeGreaterThanOrEqual(0);
    expect(response.body.misses).toBeGreaterThanOrEqual(0);

    db.close();
  });

  it("aggregates keyword and category throughput per day", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const now = new Date().toISOString();
    const log = (
      taskType: "keyword_collect" | "category_collect",
      status: "success" | "failed",
      pageCount: number,
      cardCount: number,
      durationMs: number,
    ) => store.insertTaskLog({
      orgId: 1,
      taskType,
      keywordId: null,
      keyword: "ice maker",
      marketplace: "amazon.com",
      status,
      startTime: now,
      endTime: new Date(Date.parse(now) + durationMs).toISOString(),
      pageCount,
      successCount: cardCount,
      failCount: 0,
      errorMessage: status === "failed" ? "blocked" : null,
      retryCount: 0,
      cardCount
    });
    log("keyword_collect", "success", 2, 16, 4_000);
    log("keyword_collect", "failed", 1, 8, 2_000);
    log("category_collect", "success", 2, 50, 10_000);

    const response = await api.get("/api/collectors/throughput?days=7").expect(200);
    expect(response.headers["cache-control"]).toContain("max-age=20");
    expect(response.body.days).toBe(7);
    const keyword = response.body.rows.find(
      (row: { taskType: string }) => row.taskType === "keyword_collect"
    );
    expect(keyword).toMatchObject({ marketplace: "amazon.com", jobs: 2, failures: 1, pages: 3, cards: 24 });
    expect(keyword.avgDurationSeconds).toBeCloseTo(3, 1);
    const category = response.body.rows.find(
      (row: { taskType: string }) => row.taskType === "category_collect"
    );
    expect(category).toMatchObject({ jobs: 1, failures: 0, pages: 2, cards: 50 });
    expect(response.body.byMarketplace).toEqual([
      { marketplace: "amazon.com", jobs: 3, failures: 1 }
    ]);

    db.close();
  });

  it("summarises queue depth and oldest pending age per task type", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const today = new Date().toISOString().slice(0, 10);
    store.pushJob("keyword", 1, today, 1);
    store.pushJob("keyword", 2, today, 1);
    store.pushJob("category", 3, today, 1);
    db.prepare("UPDATE amazon_collect_job_queue SET status = 'processing' WHERE task_type = 'keyword' AND target_id = 1").run();
    db.prepare("UPDATE amazon_collect_job_queue SET status = 'failed' WHERE task_type = 'category'").run();

    const response = await api.get("/api/collectors/queue-summary").expect(200);
    expect(response.headers["cache-control"]).toContain("max-age=5");
    const keyword = response.body.rows.find((row: { taskType: string }) => row.taskType === "keyword");
    expect(keyword).toMatchObject({ pending: 1, processing: 1, failed: 0 });
    expect(typeof keyword.oldestPendingMinutes).toBe("number");
    expect(typeof keyword.oldestPendingAt).toBe("string");
    const category = response.body.rows.find((row: { taskType: string }) => row.taskType === "category");
    expect(category).toMatchObject({ pending: 0, processing: 0, failed: 1 });
    expect(response.body.totals).toEqual({ pending: 1, processing: 1, failed: 1 });

    db.close();
  });

  it("exposes the effective collection limits loaded by the process", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const response = await api.get("/api/collectors/limits").expect(200);
    expect(Object.keys(response.body).sort()).toEqual(
      ["browser", "budgets", "category", "detail", "retention", "review", "search", "thresholds", "worker"]
    );
    expect(response.body.search.expectedCards).toBeGreaterThan(0);
    expect(response.body.search.pageDelayMs).toBeGreaterThanOrEqual(0);
    expect(response.body.search.stablePasses).toBeGreaterThanOrEqual(1);
    expect(response.body.search.scrollDelayMs).toBeGreaterThanOrEqual(0);
    expect(response.body.category.pageSize).toBeGreaterThan(0);
    expect(response.body.category.extraPages).toBeGreaterThanOrEqual(0);
    expect(response.body.category.viewport.width).toBeGreaterThan(0);
    expect(response.body.detail.concurrency).toBeGreaterThanOrEqual(1);
    expect(response.body.detail.cacheMaxItems).toBeGreaterThan(0);
    expect(response.body.detail.waitUntil).toEqual(expect.stringMatching(/^(domcontentloaded|commit|load)$/));
    expect(response.body.detail.settleMs).toBeGreaterThanOrEqual(0);
    expect(response.body.detail.detailFailureLimit).toBeGreaterThanOrEqual(1);
    expect(response.body.browser.waitForNetworkIdle).toEqual(expect.any(Boolean));
    expect(response.body.browser.marketplaceFidelityMode).toEqual(expect.any(String));
    expect(response.body.browser.proxyFailClosed).toEqual(expect.any(Boolean));
    expect(response.body.review.criticalNegativeThreshold).toBeGreaterThanOrEqual(1);
    expect(response.body.review.topPassSampleThreshold).toBeGreaterThanOrEqual(1);
    expect(response.body.review.topStarPages).toBeGreaterThanOrEqual(0);
    expect(response.body.review.topStarPositiveShare).toBeGreaterThanOrEqual(1);
    expect(response.body.review.topStarPositiveShare).toBeLessThanOrEqual(100);
    expect(response.body.review.timeoutMs).toBeGreaterThan(0);
    expect(response.body.review.retryCount).toBeGreaterThanOrEqual(0);
    expect(response.body.review.pageDelayMs).toBeGreaterThanOrEqual(0);
    expect(response.body.review.breakerPauseMs).toBeGreaterThanOrEqual(0);
    expect(response.body.review.reviewBreakerThreshold).toBeGreaterThanOrEqual(1);
    expect(response.body.browser.reuseEnabled).toEqual(expect.any(Boolean));
    expect(response.body.review.maxPages).toBeGreaterThanOrEqual(1);
    expect(response.body.review.collectionConcurrency).toBeGreaterThanOrEqual(1);
    expect(response.body.worker.concurrency).toBeGreaterThanOrEqual(1);
    expect(response.body.worker.pollIntervalMs).toBeGreaterThan(0);
    expect(response.body.worker.leaseDurationMs).toBeGreaterThan(0);
    expect(response.body.worker.maxRetries).toBeGreaterThanOrEqual(0);
    expect(response.body.worker.verboseLog).toEqual(expect.any(Boolean));
    expect(response.body.budgets.detailPageMs).toBeGreaterThan(0);
    expect(response.body.budgets.listPageMs).toBeGreaterThan(0);
    expect(response.body.retention.logDays).toBeGreaterThanOrEqual(1);
    expect(response.body.thresholds.adsPressurePoints).toBeGreaterThanOrEqual(1);
    expect(response.body.thresholds.brandConcentrationPoints).toBeGreaterThanOrEqual(1);
    expect(response.body.thresholds.opportunityRatingFloor).toBeGreaterThan(0);
    expect(response.body.thresholds.opportunityRatingFloor).toBeLessThanOrEqual(5);
    expect(response.body.thresholds.opportunityMinProducts).toBeGreaterThanOrEqual(1);
    expect(response.body.thresholds.collectBreakerThreshold).toBeGreaterThanOrEqual(1);

    db.close();
  });

  it("derives operational alerts from queue and coverage evidence", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const empty = await api.get("/api/collectors/alerts").expect(200);
    expect(empty.headers["cache-control"]).toContain("max-age=10");
    expect(empty.body.alerts).toEqual([]);

    const today = new Date().toISOString().slice(0, 10);
    store.pushJob("keyword", 1, today, 1);
    db.prepare("UPDATE amazon_collect_job_queue SET created_at = ? WHERE task_type = 'keyword'").run(
      new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    );

    const now = new Date().toISOString();
    const log = (errorMessage: string | null) => store.insertTaskLog({
      orgId: 1,
      taskType: "keyword_collect",
      keywordId: null,
      keyword: "ice maker",
      marketplace: "amazon.com",
      status: "success",
      startTime: now,
      endTime: now,
      pageCount: 1,
      successCount: 16,
      failCount: 0,
      errorMessage,
      retryCount: 0
    });
    log(null);
    log("Partial collection: 1/2 pages");
    log("Partial collection: 1/2 pages");

    const seeded = await api.get("/api/collectors/alerts").expect(200);
    const codes = seeded.body.alerts.map((alert: { code: string }) => alert.code);
    expect(codes).toContain("queue_stuck");
    expect(codes).toContain("keyword_partial");
    expect(seeded.body.generatedAt).toEqual(expect.any(String));

    // failure_rate: 6 jobs, 2 failed in the last week
    const failedLog = (status: "success" | "failed") => store.insertTaskLog({
      orgId: 1,
      taskType: "category_collect",
      keywordId: null,
      keyword: "ice maker",
      marketplace: "amazon.com",
      status,
      startTime: now,
      endTime: now,
      pageCount: 1,
      successCount: status === "success" ? 10 : 0,
      failCount: status === "failed" ? 1 : 0,
      errorMessage: status === "failed" ? "blocked" : null,
      retryCount: 0
    });
    for (let index = 0; index < 4; index += 1) failedLog("success");
    failedLog("failed");
    failedLog("failed");
    failedLog("failed");

    // bsr_quality: one ok plus three partial snapshots
    let categorySeq = 0;
    const quality = (status: "ok" | "partial") => {
      categorySeq += 1;
      const category = store.createCategoryMonitor({
        name: `Alert Category ${categorySeq}`,
        marketplace: "amazon.com",
        categoryUrl: `https://www.amazon.com/Best-Sellers/zgbs/home-garden/${categorySeq}`,
        crawlTopN: 100
      });
      store.recordBsrSnapshotQuality({
      snapshotDate: today,
      sourceType: "category_bestseller",
      sourceId: category.id,
      sourceName: category.name,
      marketplace: "amazon.com",
      category: category.name,
      expectedCount: 100,
      actualCount: status === "ok" ? 100 : 85,
      uniqueAsinCount: status === "ok" ? 100 : 85,
      uniqueRankCount: status === "ok" ? 100 : 85,
      minRank: 1,
      maxRank: status === "ok" ? 100 : 85,
      qualityStatus: status,
      issue: status === "ok" ? null : "Missing ranks"
      });
    };
    quality("ok");
    quality("partial");
    quality("partial");
    quality("partial");

    resetDetailCacheStats();
    for (let index = 0; index < 12; index += 1) recordDetailCacheMiss();

    const withQuality = await api.get("/api/collectors/alerts").expect(200);
    const allCodes = withQuality.body.alerts.map((alert: { code: string }) => alert.code);
    expect(allCodes).toContain("failure_rate");
    expect(allCodes).toContain("bsr_quality");
    expect(allCodes).toContain("detail_cache_low");

    process.env.AMAZON_RETENTION_INTERVAL_HOURS = "0";
    const withRetention = await api.get("/api/collectors/alerts").expect(200);
    expect(withRetention.body.alerts.map((alert: { code: string }) => alert.code)).toContain("retention_disabled");
    delete process.env.AMAZON_RETENTION_INTERVAL_HOURS;

    process.env.AMAZON_QUEUE_STUCK_MINUTES = "180";
    const relaxedQueue = await api.get("/api/collectors/alerts").expect(200);
    expect(relaxedQueue.body.alerts.map((alert: { code: string }) => alert.code)).not.toContain("queue_stuck");
    delete process.env.AMAZON_QUEUE_STUCK_MINUTES;

    const reviewLog = (topStar: number) => store.insertTaskLog({
      orgId: 1,
      taskType: "review_voc_collect",
      keywordId: null,
      keyword: "ice maker",
      marketplace: "amazon.com",
      status: "success",
      startTime: now,
      endTime: now,
      pageCount: 2,
      successCount: 10,
      failCount: 0,
      errorMessage: null,
      retryCount: 0,
      topStarPageCount: topStar,
      topStarReviewCount: topStar * 10
    });
    reviewLog(1);
    reviewLog(1);
    reviewLog(0);
    reviewLog(0);
    reviewLog(0);

    const withStarPass = await api.get("/api/collectors/alerts").expect(200);
    expect(withStarPass.body.alerts.map((alert: { code: string }) => alert.code)).toContain("top_star_frequent");

    const thinKeyword = store.createKeyword({ keyword: "thin render", marketplace: "amazon.com", status: "enabled" });
    const dayOffset = (offset: number) => {
      const date = new Date(Date.now() - offset * 86_400_000);
      return date.toISOString().slice(0, 10);
    };
    const serpRow = (date: string, position: number) => ({
      keywordId: thinKeyword.id,
      keyword: thinKeyword.keyword,
      marketplace: thinKeyword.marketplace,
      snapshotDate: date,
      pageNo: 1,
      positionInPage: position,
      absoluteRank: position,
      organicRank: position,
      sponsoredRank: null,
      asin: `B0THIN${date.replace(/-/g, "")}${position}`,
      title: "Thin",
      brand: "Acme",
      imageUrl: "",
      productUrl: "https://www.amazon.com/dp/B0THIN0001",
      currentPrice: 99,
      originalPrice: null,
      couponText: null,
      couponValue: null,
      couponRate: null,
      finalEstimatedPrice: 99,
      currency: "$",
      rating: 4.5,
      reviewCount: 10,
      iceType: null,
      isSponsored: false,
      isPrime: true,
      dealBadge: null,
      deliveryText: null,
      bsrRank: null,
      bsrCategory: null,
      bsrText: null,
      bestsellerRanks: [],
      cardBadge: null,
      boughtInPastMonth: null,
      detailCollectedAt: null
    });
    store.insertSnapshots([
      ...Array.from({ length: 8 }, (_, index) => serpRow(dayOffset(1), index + 1)),
      ...Array.from({ length: 8 }, (_, index) => serpRow(dayOffset(2), index + 1))
    ] as never);

    const withRenderGap = await api.get("/api/collectors/alerts").expect(200);
    const renderCodes = withRenderGap.body.alerts.map((alert: { code: string }) => alert.code);
    expect(renderCodes).toContain("keyword_render_gap");
    expect(withRenderGap.body).not.toHaveProperty("readouts");

    const reads = [
      vi.spyOn(store, "getQueueSummary"),
      vi.spyOn(store, "getCollectFailureSummary"),
      vi.spyOn(store, "getBsrQualitySummary"),
      vi.spyOn(store, "getKeywordCoverageSummary"),
      vi.spyOn(store, "getReviewCriticalPassStats"),
      vi.spyOn(store, "getKeywordSerpCoverage")
    ];
    const bundled = await api.get("/api/collectors/alerts").query({ include: "readouts" }).expect(200);
    for (const read of reads) expect(read).toHaveBeenCalledOnce();
    expect(bundled.body.alerts).toEqual(withRenderGap.body.alerts);

    const individualPaths = {
      queueSummary: "/queue-summary",
      failureSummary: "/failure-summary?days=7",
      bsrQuality: "/bsr-quality-summary?days=7",
      keywordCoverage: "/keyword-coverage?days=7",
      detailCache: "/detail-cache",
      reviewCriticalStats: "/review-critical-stats?days=30",
      keywordSerpCoverage: "/keyword-serp-coverage?days=7"
    };
    for (const [key, path] of Object.entries(individualPaths)) {
      const response = await api.get(`/api/collectors${path}`).expect(200);
      expect(bundled.body.readouts[key]).toEqual(response.body);
    }
    db.close();

  });

  it("splits throughput by marketplace in the response", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const now = new Date().toISOString();
    const log = (marketplace: string, status: "success" | "failed") => store.insertTaskLog({
      orgId: 1,
      taskType: "keyword_collect",
      keywordId: null,
      keyword: "ice maker",
      marketplace,
      status,
      startTime: now,
      endTime: now,
      pageCount: 1,
      successCount: status === "success" ? 16 : 0,
      failCount: status === "failed" ? 1 : 0,
      errorMessage: status === "failed" ? "blocked" : null,
      retryCount: 0
    });
    log("amazon.com", "success");
    log("amazon.com", "failed");
    log("amazon.de", "success");

    const response = await api.get("/api/collectors/throughput?days=7").expect(200);
    expect(response.body.byMarketplace).toEqual([
      { marketplace: "amazon.com", jobs: 2, failures: 1 },
      { marketplace: "amazon.de", jobs: 1, failures: 0 }
    ]);
    expect(response.body.rows.map((row: { marketplace: string }) => row.marketplace).sort()).toEqual([
      "amazon.com",
      "amazon.de"
    ]);

    db.close();
  });

  it("returns a one-shot collectors overview", async () => {
    resetDetailCacheStats();
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const empty = await api.get("/api/collectors/overview").expect(200);
    expect(empty.body).toMatchObject({
      queue: { pending: 0, processing: 0, failed: 0, oldestPendingMinutes: null },
      throughput: { jobs: 0, failures: 0, failureRate: 0 },
      bsrQuality: { total: 0, okRate: 100 },
      keywordCoverage: { jobs: 0, partialJobs: 0, partialRate: 0 },
      detailCache: { hitRate: 100 },
      serpCoverage: { lowKeywordDays: 0, repeatedKeywords: 0 }
    });

    const today = new Date().toISOString().slice(0, 10);
    store.pushJob("keyword", 1, today, 1);
    const now = new Date().toISOString();
    const log = (status: "success" | "failed", errorMessage: string | null) => store.insertTaskLog({
      orgId: 1,
      taskType: "keyword_collect",
      keywordId: null,
      keyword: "ice maker",
      marketplace: "amazon.com",
      status,
      startTime: now,
      endTime: now,
      pageCount: 1,
      successCount: status === "success" ? 16 : 0,
      failCount: status === "failed" ? 1 : 0,
      errorMessage,
      retryCount: 0
    });
    log("success", null);
    log("failed", "blocked");

    const seeded = await api.get("/api/collectors/overview").expect(200);
    expect(seeded.body.queue).toMatchObject({ pending: 1 });
    expect(seeded.body.throughput).toMatchObject({ jobs: 2, failures: 1, failureRate: 50 });
    expect(seeded.body.generatedAt).toEqual(expect.any(String));

    db.close();
  });

  it("reports keyword SERP render coverage against results_per_page or the 48-per-page default", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const today = new Date().toISOString().slice(0, 10);
    const thin = store.createKeyword({ keyword: "thin serp", marketplace: "amazon.com", status: "enabled" });
    const full = store.createKeyword({ keyword: "full serp", marketplace: "amazon.com", status: "enabled" });
    const custom = store.createKeyword({ keyword: "custom serp", marketplace: "amazon.com", status: "enabled" });
    const snapshot = (keyword: { id: number; keyword: string; marketplace: string }, pageNo: number, position: number) => ({
      keywordId: keyword.id,
      keyword: keyword.keyword,
      marketplace: keyword.marketplace,
      snapshotDate: today,
      pageNo,
      positionInPage: position,
      absoluteRank: (pageNo - 1) * 48 + position,
      organicRank: (pageNo - 1) * 48 + position,
      sponsoredRank: null,
      asin: `B0SERP${keyword.id}${pageNo}${position}`,
      title: "Product",
      brand: "Acme",
      imageUrl: "",
      productUrl: "https://www.amazon.com/dp/B0SERP0001",
      currentPrice: 99,
      originalPrice: null,
      couponText: null,
      couponValue: null,
      couponRate: null,
      finalEstimatedPrice: 99,
      currency: "$",
      rating: 4.5,
      reviewCount: 100,
      iceType: null,
      isSponsored: false,
      isPrime: true,
      dealBadge: null,
      deliveryText: null,
      bsrRank: null,
      bsrCategory: null,
      bsrText: null,
      bestsellerRanks: [],
      cardBadge: null,
      boughtInPastMonth: null,
      detailCollectedAt: null
    });
    const items = [];
    for (let pageNo = 1; pageNo <= 2; pageNo += 1) {
      for (let position = 1; position <= 24; position += 1) items.push(snapshot(thin, pageNo, position));
      for (let position = 1; position <= 48; position += 1) items.push(snapshot(full, pageNo, position));
      for (let position = 1; position <= 16; position += 1) items.push(snapshot(custom, pageNo, position));
    }
    store.insertSnapshots(items as never);
    // Explicit summary overrides the 48-per-page default for custom serp.
    store.replaceKeywordSerpForDate(
      custom.id,
      today,
      items.filter((item) => item.keywordId === custom.id) as never,
      [
        {
          keywordId: custom.id,
          keyword: custom.keyword,
          marketplace: custom.marketplace,
          snapshotDate: today,
          pageNo: 1,
          resultStart: 1,
          resultEnd: 16,
          resultTotal: 200,
          resultsPerPage: 16,
          resultText: "1-16 of 200 results"
        }
      ]
    );

    const response = await api.get("/api/collectors/keyword-serp-coverage?days=7").expect(200);
    expect(response.body.rows).toHaveLength(3);
    const thinRow = response.body.rows.find((row: { keyword: string }) => row.keyword === "thin serp");
    expect(thinRow).toMatchObject({ cards: 48, pages: 2, coverageRate: 50 });
    const fullRow = response.body.rows.find((row: { keyword: string }) => row.keyword === "full serp");
    expect(fullRow).toMatchObject({ cards: 96, pages: 2, coverageRate: 100 });
    const customRow = response.body.rows.find((row: { keyword: string }) => row.keyword === "custom serp");
    expect(customRow).toMatchObject({ cards: 32, pages: 2, coverageRate: 100 });
    expect(response.body.lowCoverage.map((row: { keyword: string }) => row.keyword)).toEqual(["thin serp"]);

    db.close();
  });

  it("reads detached worker heartbeat telemetry and raises proxy_exhausted + breaker_open alerts", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    try {
      const capturedAt = new Date().toISOString();
      const workerSnapshot = {
        capturedAt,
        browserPool: { launches: 4, reuses: 12, concurrentPeak: 2, activeLeases: 1, idleCloses: 1 },
        proxyPool: {
          configuredStaticProxies: 2,
          activeStaticProxies: 0,
          coolingDownStaticProxies: 2,
          maxFailures: 3,
          dynamicApiConfigured: false,
          dynamicApiFailureCount: 0,
          directConnectionRequests: 1,
          exhaustedEvents: 3,
          lastExhaustedAt: capturedAt,
          failClosed: true
        },
        pacers: {
          search: { minIntervalMs: 3000, jitterMs: 1500, blockPenaltyMs: 30000, consecutiveBlocks: 2, cooldownRemainingMs: 12_000 }
        },
        breakers: [
          {
            taskType: "keyword_collect",
            marketplace: "amazon.com",
            consecutiveBlocks: 3,
            pausedUntil: new Date(Date.now() + 600_000).toISOString(),
            pausedForMs: 600_000
          }
        ],
        detailCache: {
          hits: 1,
          misses: 15,
          bySource: { keyword: { hits: 1, misses: 10 }, category: { hits: 0, misses: 5 } }
        }
      };

      const heartbeatInput: WorkerHeartbeatWithRuntimeInput = {
        workerId: "detached-worker-1",
        pid: 424242,
        host: "worker-host",
        startedAt: capturedAt,
        version: "1.0.0",
        runtimeMetricsJson: JSON.stringify(workerSnapshot)
      };
      (store.recordWorkerHeartbeat as (input: WorkerHeartbeatWithRuntimeInput) => void)(heartbeatInput);

      const pool = await api.get("/api/collectors/browser-pool").expect(200);
      expect(pool.body).toMatchObject({
        launches: 4,
        reuses: 12,
        source: "worker_heartbeat",
        snapshotAt: capturedAt,
        proxy: expect.objectContaining({ exhaustedEvents: 3, failClosed: true }),
        breakers: [expect.objectContaining({ taskType: "keyword_collect", marketplace: "amazon.com" })]
      });

      const cache = await api.get("/api/collectors/detail-cache").expect(200);
      expect(cache.body).toEqual(workerSnapshot.detailCache);

      const overview = await api.get("/api/collectors/overview").expect(200);
      expect(overview.body.detailCache).toEqual({ hits: 1, misses: 15, hitRate: 6 });

      const alerts = await api.get("/api/collectors/alerts").expect(200);
      const alertCodes = alerts.body.alerts.map((item: { code: string }) => item.code);
      expect(alertCodes).toEqual(expect.arrayContaining(["proxy_exhausted", "breaker_open", "detail_cache_low"]));

      // When RUN_WORKER=true, local in-process telemetry is preferred instead of heartbeat snapshot.
      process.env.RUN_WORKER = "true";
      recordCollectionBlocked("category_collect", "amazon.de", { threshold: 1, pauseMs: 120_000 });
      const localPool = await api.get("/api/collectors/browser-pool").expect(200);
      expect(localPool.body.source).toBe("local");
      expect(localPool.body.breakers).toEqual([
        expect.objectContaining({ taskType: "category_collect", marketplace: "amazon.de" })
      ]);
    } finally {
      db.close();
    }
  });

  it("enqueues S-tier keywords first on POST /api/collect/run and returns failure diagnostics in /failure-summary", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    try {
      const cKw = store.createKeyword({ keyword: "tier c", marketplace: "amazon.com", priority: "C", status: "enabled" });
      const sKw = store.createKeyword({ keyword: "tier s", marketplace: "amazon.com", priority: "S", status: "enabled" });
      const aKw = store.createKeyword({ keyword: "tier a", marketplace: "amazon.com", priority: "A", status: "enabled" });

      const collectRes = await api.post("/api/collect/run").send({ date: isoDate() }).expect(202);
      expect(collectRes.body.map((job: { targetId: number }) => job.targetId)).toEqual([sKw.id, aKw.id, cKw.id]);

      const now = new Date().toISOString();
      store.insertTaskLog({
        orgId: 1,
        taskType: "keyword_collect",
        keywordId: sKw.id,
        keyword: sKw.keyword,
        marketplace: "amazon.com",
        status: "failed",
        startTime: now,
        endTime: now,
        pageCount: 0,
        successCount: 0,
        failCount: 1,
        errorMessage: "Amazon blocked search collection on page 1",
        retryCount: 0
      });

      const summary = await api.get("/api/collectors/failure-summary?days=7").expect(200);
      expect(summary.body.byErrorCategory).toEqual({ blocked: 1 });
      expect(summary.body.byMarketplace).toEqual([
        { marketplace: "amazon.com", totalJobs: 1, failedJobs: 1, blockedJobs: 1 }
      ]);
    } finally {
      db.close();
    }
  });

});
