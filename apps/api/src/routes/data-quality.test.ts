import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";
import { createApiApp } from "../server.js";

describe("data coverage HTTP scope and validation", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  let app: ReturnType<typeof createApiApp>;
  let cookie: string;
  const query = { from: "2026-10-30", to: "2026-11-05", marketplace: "www.amazon.com", asins: "b000test01", reviewSourceType: "synthetic" };
  beforeEach(async () => {
    db = new DatabaseSync(":memory:"); initSchema(db); store = createStore(db); app = createApiApp(store);
    const login = await request(app).post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    cookie = login.headers["set-cookie"][0] as string;
    store.importReviewDocuments(1, [{ marketplace: "amazon.com", asin: "B000TEST01", documentType: "review", externalId: "synthetic-http-1",
      rating: 1, reviewedAt: "2026-11-01", title: "Synthetic", content: "Synthetic leaking lid fixture.", sourceType: "synthetic",
      sourceReference: "synthetic-http-test", authorizationReference: null, embedding: null }]);
  });
  afterEach(() => db.close());
  it("requires an authenticated session and derives organization scope from that session", async () => {
    await request(app).get("/api/data-quality/coverage").query(query).expect(401);
    const result = await request(app).get("/api/data-quality/coverage").set("Cookie", cookie).query(query).expect(200);
    expect(result.body).toMatchObject({ reviewReadiness: "SYNTHETIC_ONLY", scope: { orgId: 1, marketplace: "amazon.com", asins: ["B000TEST01"] } });
    const other = store.createOrganization({ name: "Empty tenant" });
    store.createUser({ orgId: other.id, username: "coverage-viewer", password: "password-1234", role: "viewer" });
    const login = await request(app).post("/api/auth/login").send({ username: "coverage-viewer", password: "password-1234" }).expect(200);
    const isolated = await request(app).get("/api/data-quality/coverage").set("Cookie", login.headers["set-cookie"][0] as string).query(query).expect(200);
    expect(isolated.body.reviewReadiness).toBe("BLOCKED"); expect(isolated.body.groups).toEqual([]);
  });
  it("defaults to authorized imports and rejects invalid dates, tenant overrides, oversized ranges and pagination", async () => {
    const { reviewSourceType: _source, ...defaultQuery } = query;
    const result = await request(app).get("/api/data-quality/coverage").set("Cookie", cookie).query(defaultQuery).expect(200);
    expect(result.body.reviewReadiness).toBe("BLOCKED");
    for (const patch of [{ from: "2026-02-30" }, { from: "2026-11-06" }, { from: "2020-01-01" }, { orgId: 2 },
      { reviewSourceType: "unknown" }, { asins: "bad" }, { offset: -1 }, { limit: 1001 }, { categoryId: 0 }]) {
      await request(app).get("/api/data-quality/coverage").set("Cookie", cookie).query({ ...query, ...patch }).expect(400);
    }
  });
});
