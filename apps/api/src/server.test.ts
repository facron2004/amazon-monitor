import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SerpProductInput } from "@amazon-monitor/shared";
import type { AmazonSearchCollector, CollectedSearchPage } from "./amazon-collector.js";
import { createApiApp } from "./server.js";
import { createStore, initSchema } from "./store.js";
import { runCollectionForKeyword } from "./pipeline.js";
import { buildWorkbookBuffer } from "./reports/excel-workbook.js";
import { DAILY_REPORT_SHEET_NAMES, getWorkbookSheetNames } from "./test-support/xlsx.js";

class ControlledAmazonSearchCollector implements AmazonSearchCollector {
  async collect(): Promise<CollectedSearchPage[]> {
    return [
      {
        pageNo: 1,
        url: "https://www.amazon.com/s?k=cordless+leaf+blower&page=1",
        products: [product("B0ACME600F", "Acme Cordless Leaf Blower", 99.99)]
      }
    ];
  }
}

describe("api routes", () => {
  it("exposes a non-sensitive readiness snapshot", async () => {
    const originalRunWorker = process.env.RUN_WORKER;
    delete process.env.RUN_WORKER;
    const webDistPath = mkdtempSync(join(tmpdir(), "amazon-monitor-ready-web-"));
    writeFileSync(join(webDistPath, "index.html"), "<!doctype html>");
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    try {
      const app = createApiApp(createStore(db), {
        bootId: "boot-test",
        schemaVersion: 2,
        webDistPath,
      });
      const response = await request(app).get("/api/ready").expect(200);
      expect(response.body).toMatchObject({
        ok: true,
        bootId: "boot-test",
        schemaVersion: 2,
        database: "ready",
        worker: { required: false, status: "not_required", ageMs: null },
      });
      expect(response.body).not.toHaveProperty("password");
      expect(response.body).not.toHaveProperty("apiKey");
    } finally {
      db.close();
      rmSync(webDistPath, { force: true, recursive: true });
      if (originalRunWorker === undefined) delete process.env.RUN_WORKER;
      else process.env.RUN_WORKER = originalRunWorker;
    }
  });

  it("fails readiness when an embedded Worker is required but offline", async () => {
    const originalRunWorker = process.env.RUN_WORKER;
    process.env.RUN_WORKER = "true";
    const webDistPath = mkdtempSync(join(tmpdir(), "amazon-monitor-ready-web-"));
    writeFileSync(join(webDistPath, "index.html"), "<!doctype html>");
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    try {
      const app = createApiApp(store, { webDistPath });
      const offline = await request(app).get("/api/ready").expect(503);
      expect(offline.body).toMatchObject({
        ok: false,
        database: "ready",
        worker: { required: true, status: "offline", ageMs: null },
      });

      store.recordWorkerHeartbeat({
        workerId: "ready-test-worker",
        pid: process.pid,
        host: "ready-test-host",
        startedAt: new Date().toISOString(),
        version: "test",
        lastStatus: "completed",
      });
      const alive = await request(app).get("/api/ready").expect(200);
      expect(alive.body.worker).toMatchObject({ required: true, status: "alive" });
    } finally {
      db.close();
      rmSync(webDistPath, { force: true, recursive: true });
      if (originalRunWorker === undefined) delete process.env.RUN_WORKER;
      else process.env.RUN_WORKER = originalRunWorker;
    }
  });

  it("fails readiness when the bundled web entrypoint is missing", async () => {
    const originalRunWorker = process.env.RUN_WORKER;
    delete process.env.RUN_WORKER;
    const webDistPath = mkdtempSync(join(tmpdir(), "amazon-monitor-ready-web-"));
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    try {
      const app = createApiApp(createStore(db), { webDistPath });
      const response = await request(app).get("/api/ready").expect(503);
      expect(response.body).toMatchObject({
        ok: false,
        database: "ready",
        webAssets: false,
        worker: { required: false, status: "not_required" },
      });
    } finally {
      db.close();
      rmSync(webDistPath, { force: true, recursive: true });
      if (originalRunWorker === undefined) delete process.env.RUN_WORKER;
      else process.env.RUN_WORKER = originalRunWorker;
    }
  });

  it("allows the web development origin without retaining the retired Tauri origins", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const app = createApiApp(createStore(db));

    await request(app)
      .options("/api/auth/login")
      .set("Origin", "http://localhost:5188")
      .set("Access-Control-Request-Method", "POST")
      .expect(204)
      .expect("Access-Control-Allow-Origin", "http://localhost:5188");

    const retiredOrigin = await request(app)
      .options("/api/auth/login")
      .set("Origin", "http://tauri.localhost")
      .set("Access-Control-Request-Method", "POST")
      .expect(204);
    expect(retiredOrigin.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("starts empty, accepts keyword configuration, and can trigger real collector pipeline", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const app = createApiApp(store, { collector: new ControlledAmazonSearchCollector() });

    const login = await request(app).post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    const sessionCookie = login.headers["set-cookie"][0] as string;
    const emptySummary = await request(app)
      .get("/api/dashboard/summary?date=2026-05-17")
      .set("Cookie", sessionCookie)
      .expect(200);
    expect(emptySummary.body.activeKeywordCount).toBe(0);

    const created = await request(app)
      .post("/api/keywords")
      .set("Cookie", login.headers["set-cookie"][0] as string)
      .send({ keyword: "cordless leaf blower", marketplace: "amazon.com", crawlPages: 1 })
      .expect(201);

    const collect = await request(app).post("/api/collect/run").set("Cookie", login.headers["set-cookie"][0] as string).send({ keywordId: created.body.id, date: "2026-05-17", confirmHistoricalDate: true }).expect(202);
    expect(collect.body.status).toBe("pending");
    await runCollectionForKeyword(store, created.body.id, "2026-05-17", { collector: new ControlledAmazonSearchCollector() });

    const folders = await request(app).get("/api/competitor-folders").set("Cookie", sessionCookie).expect(200);
    expect(folders.body[0]).toMatchObject({ keywordId: created.body.id, competitorCount: 1 });

    const filtered = await request(app).get(`/api/competitors?keywordId=${created.body.id}`).set("Cookie", sessionCookie).expect(200);
    expect(filtered.body).toHaveLength(1);
    expect(filtered.body[0]).toMatchObject({ asin: "B0ACME600F", latestBsrRank: 18 });

    const bsrHistory = await request(app).get(`/api/bsr/history?date=2026-05-17&sourceType=keyword_detail&sourceId=${created.body.id}`).set("Cookie", sessionCookie).expect(200);
    expect(bsrHistory.body[0]).toMatchObject({ asin: "B0ACME600F", category: "Leaf Blowers", rank: 18, isSpecificRank: true });

    const bsrChanges = await request(app).get(`/api/bsr/changes?date=2026-05-17&sourceType=keyword_detail&sourceId=${created.body.id}`).set("Cookie", sessionCookie).expect(200);
    expect(bsrChanges.body[0]).toMatchObject({ asin: "B0ACME600F", changeType: "new_entry", currentRank: 18, previousRank: null });

    const actionInsights = await request(app).get(`/api/action-insights?date=2026-05-17&sourceType=keyword_detail&sourceId=${created.body.id}`).set("Cookie", sessionCookie).expect(200);
    expect(actionInsights.body).toEqual([]);

    await request(app).post("/api/collect/run").set("Cookie", login.headers["set-cookie"][0] as string).send({ keywordId: created.body.id, date: "2026-05-18", confirmHistoricalDate: true }).expect(202);
    await runCollectionForKeyword(store, created.body.id, "2026-05-18", { collector: new ControlledAmazonSearchCollector() });

    const unchangedHidden = await request(app)
      .get(`/api/bsr/changes?date=2026-05-18&sourceType=keyword_detail&sourceId=${created.body.id}`)
      .set("Cookie", sessionCookie)
      .expect(200);
    expect(unchangedHidden.body).toHaveLength(0);
    const unchangedVisible = await request(app)
      .get(`/api/bsr/changes?date=2026-05-18&sourceType=keyword_detail&sourceId=${created.body.id}&includeUnchanged=true`)
      .set("Cookie", sessionCookie)
      .expect(200);
    expect(unchangedVisible.body[0]).toMatchObject({ asin: "B0ACME600F", changeType: "unchanged", currentRank: 18, previousRank: 18 });

    const link = await request(app).get("/api/competitors/B0ACME600F/link").set("Cookie", sessionCookie).expect(200);
    expect(link.body.url).toContain("/dp/B0ACME600F");

    await request(app).get("/api/competitors/B0ACME600F/open").set("Cookie", sessionCookie).expect(302).expect("Location", /\/dp\/B0ACME600F/);

    const report = await request(app)
      .get("/api/reports/daily?date=2026-05-17")
      .set("Cookie", login.headers["set-cookie"][0] as string)
      .expect(200);
    expect(report.body.markdown).toContain("Amazon 关键词竞品监控日报");

    const excel = await request(app)
      .get("/api/reports/daily.xlsx?date=2026-05-17")
      .set("Cookie", login.headers["set-cookie"][0] as string)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    expect(excel.headers["content-type"]).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(excel.headers["content-disposition"]).toContain("amazon-monitor-2026-05-17.xlsx");
    const excelBuffer = excel.body as Buffer;
    expect(excelBuffer.subarray(0, 2).toString("utf8")).toBe("PK");
    expect(getWorkbookSheetNames(excelBuffer)).toEqual(DAILY_REPORT_SHEET_NAMES);

    await request(app).post("/api/demo/seed").expect(404);
  });

  it("rejects keyword marketplaces outside the Amazon allowlist", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const app = createApiApp(store);
    const login = await request(app).post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const response = await request(app)
      .post("/api/keywords")
      .set("Cookie", login.headers["set-cookie"][0] as string)
      .send({ keyword: "cordless leaf blower", marketplace: "amazon.com.evil.test", crawlPages: 1 })
      .expect(400);

    expect(response.body.message).toContain("marketplace must be a supported Amazon marketplace");
    expect(store.listKeywords()).toHaveLength(0);
  });

  it("reports unmarked async route failures as server errors", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    store.getKeywordDetail = (() => {
      throw new Error("unexpected route failure");
    }) as typeof store.getKeywordDetail;
    const app = createApiApp(store);
    const login = await request(app).post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await request(app).get("/api/keywords/1/detail").set("Cookie", login.headers["set-cookie"][0] as string).expect(500);

    expect(response.body.message).toBe("unexpected route failure");
    errorLog.mockRestore();
  });
});

function binaryParser(response: NodeJS.ReadableStream, callback: (error: Error | null, body?: Buffer) => void): void {
  const chunks: Buffer[] = [];
  response.on("data", (chunk: Buffer) => chunks.push(chunk));
  response.on("end", () => callback(null, Buffer.concat(chunks)));
  response.on("error", (error: Error) => callback(error));
}

function product(asin: string, title: string, currentPrice: number): SerpProductInput {
  return {
    asin,
    title,
    brand: title.split(" ")[0],
    imageUrl: `https://example.com/${asin}.jpg`,
    productUrl: `https://www.amazon.com/dp/${asin}`,
    currentPrice,
    originalPrice: null,
    couponText: null,
    currency: "$",
    rating: 4.4,
    reviewCount: 500,
    isSponsored: false,
    isPrime: true,
    dealBadge: null,
    deliveryText: "Tomorrow",
    bsrRank: 2345,
    bsrCategory: "Patio, Lawn & Garden",
    bsrText: "#2,345 in Patio, Lawn & Garden",
    bestsellerRanks: [{ rank: 18, category: "Leaf Blowers", url: "https://www.amazon.com/gp/bestsellers/lawn-garden/123" }],
    detailCollectedAt: "2026-05-17T00:00:00.000Z"
  };
}

describe("api authentication and docs", () => {
  it("serves OpenAPI document and same-origin API docs without authentication", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const app = createApiApp(store);

    const docsResponse = await request(app).get("/api-docs").expect(200);
    expect(docsResponse.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(docsResponse.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(docsResponse.text).toContain('/api/openapi.json');
    expect(docsResponse.text).not.toContain("unpkg.com");
    const openapiResponse = await request(app).get("/api/openapi.json").expect(200);
    const document = openapiResponse.body as OpenApiDocument;
    const paths = Object.keys(document.paths);
    expect(paths).toEqual(expect.arrayContaining([
      "/dashboard/today-actions",
      "/dashboard/events-feed",
      "/activity-events",
      "/bsr/categories",
      "/bsr/snapshots",
      "/bsr/diff",
      "/bsr/brand-matrix",
      "/bsr/new-risers",
      "/bsr/history",
      "/bsr/changes",
      "/action-insights",
      "/competitors/import",
      "/competitors/{id}",
      "/competitors/{id}/snapshots",
      "/competitors/{id}/timeline",
      "/events",
      "/events/{id}/convert-to-task",
      "/insight-events",
      "/insight-events/trend",
      "/insight-events/{id}/review",
      "/asin-watch-states",
      "/keywords/{id}/history",
      "/tasks/{id}/complete",
      "/reports/insights/period"
    ]));
    expect(queryParameterNames(document, "/insight-events")).toEqual(expect.arrayContaining([
      "date",
      "reviewedOnDate",
      "sortBy",
      "reviewCadence",
      "actionStage",
      "scoreDriver",
      "strategyTag"
    ]));
    expect(queryParameterNames(document, "/insight-events/review-due")).toEqual(expect.arrayContaining([
      "date",
      "sortBy",
      "attributionTag",
      "evidenceMovement",
      "reviewCadence",
      "actionStage",
      "scoreDriver",
      "strategyTag",
      "coreOnly",
      "newBreakoutOnly"
    ]));
    expect(queryParameterNames(document, "/insight-events/trend")).toEqual(expect.arrayContaining([
      "reviewedOnDate",
      "assignee",
      "reviewCadence",
      "actionStage",
      "unassignedOnly",
      "coreOnly",
      "newBreakoutOnly",
      "sortBy"
    ]));
    await request(app).get("/api/health").expect(200);

  });

  it("does not authenticate requests through the retired global API key", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalApiKey = process.env.AMAZON_MONITOR_API_KEY;
    const originalInitialPassword = process.env.ADMIN_INITIAL_PASSWORD;
    process.env.NODE_ENV = "development";
    process.env.AMAZON_MONITOR_API_KEY = "retired-global-key";
    process.env.ADMIN_INITIAL_PASSWORD = "Admin123!";
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const app = createApiApp(store);

      await request(app)
        .get("/api/dashboard/summary?date=2026-05-17")
        .set("Authorization", "Bearer retired-global-key")
        .expect(401);

      const login = await request(app)
        .post("/api/auth/login")
        .send({ username: "admin", password: "Admin123!" })
        .expect(200);
      await request(app)
        .get("/api/dashboard/summary?date=2026-05-17")
        .set("Cookie", login.headers["set-cookie"][0] as string)
        .expect(200);
    } finally {
      db.close();
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
      if (originalApiKey === undefined) delete process.env.AMAZON_MONITOR_API_KEY;
      else process.env.AMAZON_MONITOR_API_KEY = originalApiKey;
      if (originalInitialPassword === undefined) delete process.env.ADMIN_INITIAL_PASSWORD;
      else process.env.ADMIN_INITIAL_PASSWORD = originalInitialPassword;
    }
  });

  it("requires a login session for business APIs in development", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";

    try {
      const db = new DatabaseSync(":memory:");
      initSchema(db);
      const store = createStore(db);
      const app = createApiApp(store);

      await request(app).get("/api/health").expect(200);
      await request(app).post("/api/auth/register-first-user").send({}).expect(400);
      await request(app).get("/api/dashboard/summary?date=2026-07-11").expect(401);
      await request(app).get("/api/categories").expect(401);
      await request(app).post("/api/collectors/run").send({ date: "2026-07-11" }).expect(401);

      await request(app)
        .post("/api/auth/register-first-user")
        .send({ username: "owner", password: "password-1234" })
        .expect(201);
      const login = await request(app)
        .post("/api/auth/login")
        .send({ username: "owner", password: "password-1234" })
        .expect(200);
      await request(app)
        .get("/api/dashboard/summary?date=2026-07-11")
        .set("Cookie", login.headers["set-cookie"][0] as string)
        .expect(200);

      store.createUser({
        orgId: 1,
        username: "readonly-dev",
        password: "Developer123!",
        role: "developer",
        displayName: "Read-only Developer"
      });
      const developerLogin = await request(app)
        .post("/api/auth/login")
        .send({ username: "readonly-dev", password: "Developer123!" })
        .expect(200);
      const developerToken = developerLogin.headers["set-cookie"][0] as string;
      await request(app).get("/api/categories").set("Cookie", developerToken).expect(200);
      await request(app)
        .post("/api/categories")
        .set("Cookie", developerToken)
        .send({})
        .expect(403);
      await request(app)
        .get("/api/competitors/B0TEST/open")
        .set("Cookie", developerToken)
        .expect(403);
      await request(app)
        .post("/api/auth/logout")
        .set("Cookie", developerToken)
        .expect(204);

      store.createUser({
        orgId: 1,
        username: "product-researcher",
        password: "Researcher123!",
        role: "product_researcher",
        displayName: "Product Researcher"
      });
      const researcherLogin = await request(app)
        .post("/api/auth/login")
        .send({ username: "product-researcher", password: "Researcher123!" })
        .expect(200);
      const researcherToken = researcherLogin.headers["set-cookie"][0] as string;
      await request(app)
        .post("/api/tasks")
        .set("Cookie", researcherToken)
        .send({ sourceType: "manual", title: "Review competitor evidence", taskType: "competitor", priority: "P1" })
        .expect(201);
      await request(app)
        .post("/api/categories")
        .set("Cookie", researcherToken)
        .send({})
        .expect(403);

      store.createUser({
        orgId: 1,
        username: "workflow-viewer",
        password: "Viewer123!",
        role: "viewer",
        displayName: "Workflow Viewer"
      });
      const viewerLogin = await request(app)
        .post("/api/auth/login")
        .send({ username: "workflow-viewer", password: "Viewer123!" })
        .expect(200);
      await request(app)
        .post("/api/tasks")
        .set("Cookie", viewerLogin.headers["set-cookie"][0] as string)
        .send({ sourceType: "manual", title: "Blocked task", taskType: "other", priority: "P2" })
        .expect(403);

      store.createUser({
        orgId: 1,
        username: "catalog-operator",
        password: "Operator123!",
        role: "operator",
        displayName: "Catalog Operator"
      });
      const operatorLogin = await request(app)
        .post("/api/auth/login")
        .send({ username: "catalog-operator", password: "Operator123!" })
        .expect(200);
      await request(app)
        .post("/api/categories")
        .set("Cookie", operatorLogin.headers["set-cookie"][0] as string)
        .send({
          name: "Ice Makers",
          marketplace: "amazon.com",
          categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/appliances/2399939011"
        })
        .expect(201);

      db.close();
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  });
});

interface OpenApiParameter {
  name: string;
  in: string;
}

interface OpenApiPathItem {
  get?: {
    parameters?: OpenApiParameter[];
  };
}

interface OpenApiDocument {
  paths: Record<string, OpenApiPathItem>;
}

function queryParameterNames(document: OpenApiDocument, path: string): string[] {
  return document.paths[path]?.get?.parameters
    ?.filter((parameter) => parameter.in === "query")
    .map((parameter) => parameter.name) ?? [];
}

describe("queue routing", () => {
  it("allows pushing, listing, and retrieving job status via API", async () => {
    delete process.env.AMAZON_MONITOR_API_KEY;
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const app = createApiApp(store);
    const api = request.agent(app);
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const created = await api
      .post("/api/keywords")
      .send({ keyword: "test keyword", marketplace: "amazon.com", crawlPages: 1 })
      .expect(201);

    const postRes = await api
      .post("/api/collect/run")
      .send({ keywordId: created.body.id, date: "2026-06-11", confirmHistoricalDate: true })
      .expect(202);

    expect(postRes.body).toMatchObject({
      taskType: "keyword",
      targetId: created.body.id,
      date: "2026-06-11",
      status: "pending"
    });

    const listRes = await api
      .get("/api/collect/jobs")
      .expect(200);

    expect(listRes.body).toHaveLength(1);
    expect(listRes.body[0].id).toBe(postRes.body.id);

    const getRes = await api
      .get(`/api/collect/jobs/${postRes.body.id}`)
      .expect(200);

    expect(getRes.body).toMatchObject(postRes.body);

    await api
      .get("/api/collect/jobs/99999")
      .expect(404);
  });
});

describe("file import request limits", () => {
  it("accepts a valid workbook over 1 MiB only on the import path", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const source = store.createDataSource({
        orgId: 1,
        name: "Large workbook import",
        sourceType: "csv_import",
        marketplace: "US"
      });
      const workbook = buildWorkbookBuffer([
        {
          name: "Import",
          rows: [
            ["sku", "asin", "title", "date"],
            ["LARGE-SKU-1", "B0LARGE001", "Valid large workbook product", "2026-07-21"]
          ]
        },
        {
          name: "Padding",
          rows: Array.from({ length: 100 }, () => ["x".repeat(20_000)])
        }
      ]);
      expect(workbook.byteLength).toBeGreaterThan(1024 * 1024);
      expect(workbook.byteLength).toBeLessThanOrEqual(5 * 1024 * 1024);
      const app = createApiApp(store);
      const api = request.agent(app);
      await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

      const imported = await api
        .post(`/api/data-sources/${source.id}/import/products`)
        .send({
          format: "xlsx",
          contentBase64: workbook.toString("base64"),
          fileName: "large-valid-workbook.xlsx"
        })
        .expect(200);
      expect(imported.body).toMatchObject({ totalRows: 1, importedRows: 1, failedRows: 0 });
      expect(store.getProductBySku(1, "US", "LARGE-SKU-1")).toMatchObject({ title: "Valid large workbook product" });

      // The raised limit is path-scoped: unrelated JSON endpoints keep 1 MiB.
      await api
        .post("/api/data-sources")
        .send({ name: "x".repeat(1024 * 1024 + 100), sourceType: "csv_import" })
        .expect(413);
    } finally {
      db.close();
    }
  });
});
