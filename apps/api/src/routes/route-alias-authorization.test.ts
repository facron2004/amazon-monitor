import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiApp } from "../server.js";
import { createStore, initSchema } from "../store.js";

/**
 * Regression for the capability map in `business-request-authorization.ts`.
 *
 * Two families of endpoints are registered under more than one prefix:
 *  - `routes/insight-events.ts` registers the same handlers as both
 *    `/api/insight-events…` (canonical) and `/api/events…` (alias).
 *  - `routes/competitors.ts` registers `/api/competitors/:asin/open` next to the
 *    BSR-category twin `/api/category-products/:asin/open` (both are the
 *    capability-gated GETs whose path ends in `/open`).
 *
 * The capability map only listed the canonical prefixes, so a role that is allowed
 * on the canonical route (e.g. `manager` via `manage_workflow` /
 * `manage_competitors`) received `403 Forbidden` from the alias. These tests call
 * the real app with a real session and assert the handler is reached for both
 * prefixes, and that the role gate stays identical.
 */
describe("route alias authorization parity", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  let managerApi: ReturnType<typeof request.agent>;
  let viewerApi: ReturnType<typeof request.agent>;

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    store = createStore(db);
    const org = store.createOrganization({ name: "Alias parity org" });
    store.createUser({ orgId: org.id, username: "alias-manager", password: "password-1234", role: "manager" });
    store.createUser({ orgId: org.id, username: "alias-viewer", password: "password-1234", role: "viewer" });
    const app = createApiApp(store);
    managerApi = request.agent(app);
    viewerApi = request.agent(app);
    await managerApi.post("/api/auth/login").send({ username: "alias-manager", password: "password-1234" }).expect(200);
    await viewerApi.post("/api/auth/login").send({ username: "alias-viewer", password: "password-1234" }).expect(200);
  });

  afterEach(() => {
    db.close();
  });

  it("lets a manager acknowledge/ignore an event through the /api/events alias", async () => {
    const acknowledge = await managerApi.post("/api/events/evt-missing/acknowledge").expect(404);
    expect(acknowledge.body).toEqual({ message: "insight event not found" });
    const ignore = await managerApi.post("/api/events/evt-missing/ignore").expect(404);
    expect(ignore.body).toEqual({ message: "insight event not found" });
  });

  it("matches the canonical /api/insight-events status route for every alias action", async () => {
    const cases = [
      { alias: "/api/events/evt-missing/acknowledge", canonicalStatus: "FOLLOWED" },
      { alias: "/api/events/evt-missing/ignore", canonicalStatus: "IGNORED" },
    ];
    for (const entry of cases) {
      const aliasResponse = await managerApi.post(entry.alias);
      const canonicalResponse = await managerApi
        .patch("/api/insight-events/evt-missing/status")
        .send({ status: entry.canonicalStatus });
      expect(aliasResponse.status).toBe(canonicalResponse.status);
      expect(aliasResponse.body).toEqual(canonicalResponse.body);
    }
  });

  it("lets a manager convert an /api/events alias item into a task (handler reached)", async () => {
    const response = await managerApi.post("/api/events/evt-missing/convert-to-task").expect(404);
    expect(response.body).toEqual({ message: "insight event not found" });
  });

  it("lets a manager open a category product on Amazon like the competitor twin", async () => {
    const categoryProduct = await managerApi.get("/api/category-products/B0ABCDEFGH/open").expect(404);
    expect(categoryProduct.body).toEqual({ message: "category product link not found" });
    const competitor = await managerApi.get("/api/competitors/B0ABCDEFGH/open").expect(404);
    expect(competitor.body).toEqual({ message: "product link not found" });
  });

  it("keeps read-only roles out of every alias write and /open redirect", async () => {
    for (const path of [
      "/api/events/evt-missing/acknowledge",
      "/api/events/evt-missing/ignore",
      "/api/events/evt-missing/convert-to-task",
    ]) {
      const response = await viewerApi.post(path).expect(403);
      expect(response.body).toEqual({ message: "Forbidden: role cannot modify this business domain" });
    }
    for (const path of ["/api/category-products/B0ABCDEFGH/open", "/api/competitors/B0ABCDEFGH/open"]) {
      const response = await viewerApi.get(path).expect(403);
      expect(response.body).toEqual({ message: "Forbidden: role cannot modify this business domain" });
    }
  });
});
