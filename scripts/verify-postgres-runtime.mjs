import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cwd = process.cwd();
const directory = mkdtempSync(join(tmpdir(), "amazon-monitor-postgres-runtime-"));
const schema = `runtime_test_${randomUUID().replaceAll("-", "")}`;
const password = randomUUID();
Object.assign(process.env, {
  DATABASE_SCHEMA: schema,
  ADMIN_INITIAL_PASSWORD: password,
  HOST: "127.0.0.1",
  PORT: "0",
  ENABLE_CRON: "false",
  RUN_WORKER: "false",
  WEB_DIST_PATH: directory,
});
delete process.env.DESKTOP_PROCESS_ROLE;
writeFileSync(join(directory, "index.html"), "<!doctype html><title>PostgreSQL runtime smoke</title>");
process.chdir(directory);

let storeHandle;
let second;
let api;
let worker;
let workerRun;
try {
  const { openServiceStore } = await import("../apps/api/dist/store/service-store.js");
  storeHandle = openServiceStore();
  second = openServiceStore();
  const { store, db } = storeHandle;
  const orgId = store.listOrganizations()[0].id;
  const date = "2026-12-03";
  const { upsertCompetitorActionInsights } = await import("../apps/api/dist/store/action-insight-migrations.js");
  const brandInsight = {
    insightDate: date, sourceType: "category_bestseller", sourceId: null,
    sourceName: "Test category", marketplace: "amazon.com", category: "Ice makers",
    asin: null, brand: "Test brand", title: "Original", insightType: "brand_push", confidence: "high",
    currentRank: null, previousRank: null, rankChange: null, price: null, productUrl: null,
    evidence: "Observed", inferredAction: "Review", suggestedResponse: "Track",
  };
  const productInsight = { ...brandInsight, asin: "B000000003", insightType: "bsr_new_entry" };
  upsertCompetitorActionInsights(db, [brandInsight, productInsight]);
  upsertCompetitorActionInsights(db, [
    { ...brandInsight, title: "Updated brand" },
    { ...productInsight, title: "Updated ASIN" },
  ]);
  assert.deepEqual(db.prepare("SELECT asin, title FROM amazon_competitor_action_insight ORDER BY id").all(), [
    { asin: null, title: "Updated brand" },
    { asin: "B000000003", title: "Updated ASIN" },
  ]);

  const keyword = store.createKeyword({ orgId, keyword: "ice maker", marketplace: "amazon.com" });
  assert.equal(second.store.getKeyword(keyword.id, orgId)?.keyword, "ice maker");
  db.transaction(() => {
    assert.throws(() => db.transaction(() => {
      store.createKeyword({ orgId, keyword: "discarded", marketplace: "amazon.com" });
      throw new Error("rollback fixture");
    }), /rollback fixture/);
  });
  assert.equal(second.store.listKeywords({ orgId }).length, 1);

  const pending = store.pushJob("keyword", keyword.id, date, orgId);
  assert.equal(second.store.pushJob("keyword", keyword.id, date, orgId).id, pending.id);
  db.transaction(() => {
    db.prepare("SELECT id FROM amazon_collect_job_queue WHERE id = ? FOR UPDATE").get(pending.id);
    assert.equal(second.store.claimNextJob("locked-row-check", 30_000), null);
  });

  store.importReviewDocuments(orgId, [{
    marketplace: "amazon.com", asin: "B000000001", documentType: "review", externalId: "test",
    rating: 4, reviewedAt: date, title: "Portable ice maker", content: "Quiet countertop appliance",
    sourceType: "synthetic", sourceReference: "fixture", authorizationReference: null, embedding: null,
  }]);
  assert.equal(second.store.searchReviewDocuments({ orgId }, "countertop")[0]?.document.externalId, "test");
  assert.equal(store.getDataCoverageSnapshot({ orgId, from: date, to: date, reviewSourceType: "synthetic" }).groups.length, 1);
  const product = store.createProduct({
    orgId, sku: "TEST-001", marketplace: "amazon.com", asin: "B000000002", title: "Ice maker",
  });
  store.upsertProductReview({
    productId: product.id, reviewDate: date, externalReviewId: "voc", rating: 2,
    title: "Noisy unit", body: "The fan is loud.", sentiment: "negative", topics: ["noise"],
  });
  assert.equal(store.getReviewVocSummary(product.id, { orgId, date })?.topTopics[0]?.topic, "noise");

  api = await import("../apps/api/dist/index.js");
  const server = api.startServer(true);
  if (!server.listening) await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const ready = await fetch(`${origin}/api/ready`);
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).database, "ready");
  const login = await fetch(`${origin}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie);
  const dashboard = await fetch(`${origin}/api/dashboard/summary?date=${date}`, { headers: { cookie } });
  assert.equal(dashboard.status, 200);
  assert.ok((await dashboard.json()).operations);

  worker = await import("../apps/api/dist/worker.js");
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Worker did not complete its test job")), 10_000);
    workerRun = worker.startWorker(undefined, {
      handleSignals: false,
      concurrency: 1,
      pollIntervalMs: 25,
      runner: async () => ({ status: "success" }),
      onJobCompleted: (job) => {
        clearTimeout(timer);
        resolve(job);
      },
    });
    workerRun.catch((error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  assert.equal(store.getJobStatus(pending.id, orgId)?.status, "completed");
  console.log("PostgreSQL schema, authenticated API, two queue connections, independent Worker and full-text search passed");
} finally {
  await worker?.stopWorker();
  await workerRun?.catch(() => undefined);
  await api?.stopServer();
  second?.close();
  if (storeHandle) {
    try {
      // The random schema above is created exclusively for this smoke test.
      storeHandle.db.exec(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      storeHandle.close();
    }
  }
  process.chdir(cwd);
  rmSync(directory, { recursive: true, force: true });
}
