import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";
import { createApiApp } from "../server.js";
import { syntheticReviewEmbeddingProvider } from "../test-support/review-embedding-fixtures.js";
import { waitForReviewIndexing } from "../services/review-indexing-service.js";

describe("automatic embedding HTTP lifecycle", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  let app: ReturnType<typeof createApiApp>;
  let fixture: ReturnType<typeof syntheticReviewEmbeddingProvider>;
  let cookie: string;
  const scope = { marketplace: "amazon.com", asins: ["B000TEST01"], sourceType: "synthetic" };
  const query = { marketplace: "amazon.com", asins: "B000TEST01", sourceType: "synthetic" };
  const body = { format: "json", sourceType: "synthetic", sourceReference: "synthetic-http-embedding",
    documents: [{ marketplace: "amazon.com", asin: "B000TEST01", externalId: "http-1", reviewedAt: "2026-11-01", content: "The lid is leaking in normal use." }] };
  beforeEach(async () => {
    db = new DatabaseSync(":memory:"); initSchema(db); store = createStore(db); fixture = syntheticReviewEmbeddingProvider();
    app = createApiApp(store, { reviewEmbeddingProvider: fixture.provider });
    const login = await request(app).post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    cookie = login.headers["set-cookie"][0] as string;
  });
  afterEach(async () => { await waitForReviewIndexing(store); db.close(); });

  it("indexes imports in the background, generates query vectors, and reuses an unchanged index", async () => {
    const imported = await request(app).post("/api/review-documents/import").set("Cookie", cookie).send(body).expect(201);
    expect(imported.body.semanticIndexing).toBe("accepted");
    await waitForReviewIndexing(store);
    const status = await request(app).get("/api/review-documents/index-status").set("Cookie", cookie).query(query).expect(200);
    expect(status.body).toMatchObject({ available: true, totalDocuments: 1, totals: { indexed: 1 }, recentCallsScope: "organization_source_profile" });
    const searched = await request(app).post("/api/review-documents/search").set("Cookie", cookie).send({ ...scope, query: "puddle", mode: "hybrid" }).expect(200);
    expect(searched.body).toMatchObject({ mode: "hybrid", embedding: { origin: "generated" } });
    expect(searched.body.hits[0].matchedChunk.text).toContain("leaking");
    expect((await request(app).post("/api/review-documents/search").set("Cookie", cookie).send({ ...scope, query: "puddle", mode: "hybrid" }).expect(200)).body.embedding.origin).toBe("cache");
    await request(app).post("/api/review-documents/index").set("Cookie", cookie).send(scope).expect(202);
    await waitForReviewIndexing(store);
    expect(fixture.calls).toHaveLength(2);
    expect(JSON.stringify(status.body)).not.toContain("apiKey");
  });
  it("lets viewers search/read status while denying indexing and tenant overrides", async () => {
    await request(app).post("/api/review-documents/import").set("Cookie", cookie).send(body).expect(201); await waitForReviewIndexing(store);
    store.createUser({ orgId: 1, username: "embedding-viewer", password: "password-1234", role: "viewer" });
    const login = await request(app).post("/api/auth/login").send({ username: "embedding-viewer", password: "password-1234" }).expect(200);
    const viewer = login.headers["set-cookie"][0] as string;
    await request(app).get("/api/review-documents/index-status").set("Cookie", viewer).query(query).expect(200);
    await request(app).post("/api/review-documents/search").set("Cookie", viewer).send({ ...scope, query: "puddle", mode: "hybrid" }).expect(200);
    await request(app).post("/api/review-documents/index").set("Cookie", viewer).send(scope).expect(403);
    await request(app).get("/api/review-documents/index-status").query(query).expect(401);
    for (const patch of [{ orgId: 2 }, { baseUrl: "https://attacker.invalid" }, { model: "caller-model" }, { limit: 101 }, { asins: [] }]) {
      await request(app).post("/api/review-documents/index").set("Cookie", cookie).send({ ...scope, ...patch }).expect(400);
    }
  });
  it("never returns other tenant/source indexes or usage rows", async () => {
    await request(app).post("/api/review-documents/import").set("Cookie", cookie).send(body).expect(201); await waitForReviewIndexing(store);
    const authorized = await request(app).get("/api/review-documents/index-status").set("Cookie", cookie).query({ ...query, sourceType: "authorized_import" }).expect(200);
    expect(authorized.body.totalDocuments).toBe(0); expect(authorized.body.recentCalls).toEqual([]);
    const other = store.createOrganization({ name: "Other embedding HTTP tenant" });
    store.createUser({ orgId: other.id, username: "other-embedding-admin", password: "password-1234", role: "admin" });
    const login = await request(app).post("/api/auth/login").send({ username: "other-embedding-admin", password: "password-1234" }).expect(200);
    const isolated = await request(app).get("/api/review-documents/index-status").set("Cookie", login.headers["set-cookie"][0] as string).query(query).expect(200);
    expect(isolated.body.totalDocuments).toBe(0); expect(isolated.body.recentCalls).toEqual([]);
  });
  it("reports disabled configuration as unknown and keeps keyword/manual-vector paths available", async () => {
    app = createApiApp(store, { reviewEmbeddingProvider: null });
    await request(app).post("/api/review-documents/import").set("Cookie", cookie).send(body).expect(201);
    const status = await request(app).get("/api/review-documents/index-status").set("Cookie", cookie).query(query).expect(200);
    expect(status.body).toMatchObject({ available: false, unavailableReason: "disabled", totals: null, totalDocuments: null });
    await request(app).post("/api/review-documents/index").set("Cookie", cookie).send(scope).expect(503);
    const result = await request(app).post("/api/review-documents/search").set("Cookie", cookie).send({ ...scope, query: "leaking", mode: "hybrid" }).expect(200);
    expect(result.body.mode).toBe("keyword"); expect(result.body.hits).toHaveLength(1); expect(fixture.calls).toEqual([]);
  });
});
