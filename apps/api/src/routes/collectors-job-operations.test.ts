import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApiApp } from "../server.js";
import { createStore, initSchema } from "../store.js";

let db: DatabaseSync;
let store: ReturnType<typeof createStore>;
let app: ReturnType<typeof createApiApp>;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  initSchema(db);
  store = createStore(db);
  app = createApiApp(store);
});
afterEach(() => db.close());

describe("collector job operations API", () => {
  it("supports filtered pages, cancellation and retry with organization isolation", async () => {
    const keyword = store.createKeyword({ orgId: 1, keyword: "ice maker", marketplace: "amazon.com", crawlPages: 1 });
    const job = store.pushJob("keyword", keyword.id, "2026-12-07", 1);
    const otherOrg = store.createOrganization({ name: "Other" });
    store.createKeyword({ orgId: otherOrg.id, keyword: "other keyword", marketplace: "amazon.com", crawlPages: 1 });
    const otherJob = store.pushJob("keyword", keyword.id, "2026-12-07", otherOrg.id);

    const api = request.agent(app);
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    const lookup = { status: "pending", taskType: "keyword", query: "ICE MAKER", limit: 1 };
    const page = await api.get("/api/collectors/jobs/page").query(lookup).expect(200);
    expect(page.body).toMatchObject({ total: 1, limit: 1, offset: 0 });
    expect(page.body.jobs[0].id).toBe(job.id);
    const pastEnd = await api.get("/api/collectors/jobs/page").query({ ...lookup, offset: 1 }).expect(200);
    expect(pastEnd.body).toEqual({ jobs: [], total: 1, limit: 1, offset: 1 });

    const cancelled = await api.post(`/api/collectors/jobs/${job.id}/cancel`).expect(200);
    expect(cancelled.body.job.status).toBe("cancelled");
    await api.post(`/api/collectors/jobs/${job.id}/cancel`).expect(200);
    await api.post(`/api/collectors/jobs/${otherJob.id}/cancel`).expect(404);

    const retried = await api.post(`/api/collectors/jobs/${job.id}/retry`).expect(202);
    expect(retried.body.job.id).not.toBe(job.id);
    expect(retried.body.job.status).toBe("pending");
    expect(store.getJobStatus(job.id)?.status).toBe("cancelled");
  });

  it("requires collection management and rejects invalid state transitions", async () => {
    const job = store.pushJob("keyword", 1, "2026-12-07", 1);
    const claimed = store.claimNextJob("worker", 60_000)!;
    store.completeJob(claimed.id, claimed.leaseOwner, claimed.leaseToken);

    const viewer = store.createUser({ orgId: 1, username: "viewer", password: "Viewer123!", role: "viewer" });
    const api = request.agent(app);
    await api.post("/api/auth/login").send({ username: "viewer", password: "Viewer123!" }).expect(200);
    await api.post(`/api/collectors/jobs/${job.id}/cancel`).expect(403);
    await api.post(`/api/collectors/jobs/${job.id}/retry`).expect(403);

    const admin = request.agent(app);
    await admin.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    await admin.post(`/api/collectors/jobs/${job.id}/cancel`).expect(409);
    expect(viewer.role).toBe("viewer");
  });

  it("returns display fields only for distinct targets on the organization’s current page", async () => {
    const marketplace = "amazon.com";
    const keyword = store.createKeyword({ keyword: "ice maker", marketplace, status: "disabled" });
    const category = store.createCategoryMonitor({ name: "Ice Makers", marketplace, categoryUrl: "https://www.amazon.com/zgbs/home-garden/2399939011" });
    const active = store.createProduct({ orgId: 1, sku: "ACTIVE", asin: "B012345678", marketplace, title: "Product A" });
    const paused = store.createProduct({ orgId: 1, sku: "PAUSED", asin: "B087654321", marketplace, title: "Paused", status: "paused" });
    const otherOrg = store.createOrganization({ name: "Other labels" });
    const otherProduct = store.createProduct({ orgId: otherOrg.id, sku: "FOREIGN", asin: "B023456789", marketplace, title: "Foreign" });
    const date = "2026-12-07";
    store.pushJob("keyword", keyword.id, date, 1);
    store.pushJob("category", category.id, date, 1);
    store.pushJob("review_voc", active.id, date, 1);
    store.pushJob("review_voc", paused.id, date, 1);
    store.pushJob("review_voc", otherProduct.id, date, 1);
    store.pushJob("review_voc", active.id, "2026-12-06", 1);

    const api = request.agent(app);
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    const full = await api.get("/api/collectors/jobs/page?include=targets").expect(200);
    const productLabel = { id: active.id, sku: active.sku, asin: active.asin, marketplace };
    expect(full.body.total).toBe(6);
    expect(full.body.targets).toEqual({
      keywords: [{ id: keyword.id, keyword: keyword.keyword, marketplace }],
      categories: [{ id: category.id, name: category.name, marketplace }],
      products: [productLabel]
    });

    const searched = await api.get("/api/collectors/jobs/page").query({ query: "ACTIVE", include: "targets", limit: 1 }).expect(200);
    expect(searched.body.jobs).toHaveLength(1);
    expect(searched.body.total).toBe(2);
    expect(searched.body.targets).toEqual({ keywords: [], categories: [], products: [productLabel] });
    const empty = await api.get("/api/collectors/jobs/page?include=targets&offset=99").expect(200);
    expect(empty.body.targets).toEqual({ keywords: [], categories: [], products: [] });
  });
});
