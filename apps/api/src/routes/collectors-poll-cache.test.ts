import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiApp } from "../server.js";
import { createStore, initSchema } from "../store.js";
import { resetCollectorPollCaches } from "./collectors.js";

/**
 * The shell polls `/api/collectors/{freshness,queue-stats,worker-status}` on
 * every view switch. They are served from a 3 s in-process cache; these tests
 * pin the three properties that cache has to keep: hits, per-organization keys
 * and an explicit reset that makes writes visible immediately.
 */
describe("shell poll caches", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetCollectorPollCaches();
  });

  it("serves repeat polls without touching the store", async () => {
    const { api, store } = await setupAuthenticatedApi();
    const freshness = vi.spyOn(store, "getCollectionFreshness");
    const queueStats = vi.spyOn(store, "getQueueStats");
    const workerStatus = vi.spyOn(store, "getWorkerStatus");

    await api.get("/api/collectors/freshness").expect(200);
    await api.get("/api/collectors/freshness").expect(200);
    expect(freshness).toHaveBeenCalledTimes(1);

    await api.get("/api/collectors/queue-stats").expect(200);
    await api.get("/api/collectors/queue-stats").expect(200);
    expect(queueStats).toHaveBeenCalledTimes(1);

    await api.get("/api/collectors/worker-status").expect(200);
    await api.get("/api/collectors/worker-status").expect(200);
    expect(workerStatus).toHaveBeenCalledTimes(1);
  });

  it("expires the cached value after the TTL", async () => {
    const { api, store } = await setupAuthenticatedApi();
    const freshness = vi.spyOn(store, "getCollectionFreshness");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T00:00:00.000Z"));
    await api.get("/api/collectors/freshness").expect(200);
    await api.get("/api/collectors/freshness").expect(200);
    expect(freshness).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-12-05T00:00:03.200Z"));
    await api.get("/api/collectors/freshness").expect(200);
    expect(freshness).toHaveBeenCalledTimes(2);
  });

  it("keys the cache by organization and resets on demand", async () => {
    const { store, firstApi, secondApi } = await setupTwoOrganizations();
    const queueStats = vi.spyOn(store, "getQueueStats");

    const first = await firstApi.get("/api/collectors/queue-stats").expect(200);
    const second = await secondApi.get("/api/collectors/queue-stats").expect(200);
    expect(queueStats).toHaveBeenCalledTimes(2);

    // Same endpoint, different organizations: each gets its own queue depth.
    expect(first.body).toMatchObject({ pendingCount: 1 });
    expect(second.body).toMatchObject({ pendingCount: 0 });

    // A repeat poll for the first org is a hit (so its value is served again).
    const repeat = await firstApi.get("/api/collectors/queue-stats").expect(200);
    expect(repeat.body).toEqual(first.body);
    expect(queueStats).toHaveBeenCalledTimes(2);

    // The explicit reset is what write paths and tests use.
    resetCollectorPollCaches();
    await firstApi.get("/api/collectors/queue-stats").expect(200);
    expect(queueStats).toHaveBeenCalledTimes(3);
  });
});

async function setupAuthenticatedApi() {
  const db = new DatabaseSync(":memory:");
  initSchema(db);
  const store = createStore(db);
  const organization = store.createOrganization({ name: "Poll cache org" });
  store.createUser({
    orgId: organization.id,
    username: "poll-operator",
    password: "password-1234",
    role: "operator",
  });
  const app = createApiApp(store);
  const api = request.agent(app);
  await api
    .post("/api/auth/login")
    .send({ username: "poll-operator", password: "password-1234" })
    .expect(200);
  return { app, api, db, store, orgId: organization.id };
}

async function setupTwoOrganizations() {
  const db = new DatabaseSync(":memory:");
  initSchema(db);
  const store = createStore(db);
  const firstOrg = store.createOrganization({ name: "First poll org" });
  const secondOrg = store.createOrganization({ name: "Second poll org" });
  for (const [orgId, username] of [
    [firstOrg.id, "first-poll"],
    [secondOrg.id, "second-poll"],
  ] as const) {
    store.createUser({ orgId, username, password: "password-1234", role: "operator" });
  }
  const keyword = store.createKeyword({
    keyword: "countertop ice maker",
    marketplace: "amazon.com",
    crawlPages: 1,
    status: "enabled",
  });
  // Only the first organization queues work, so queue depth differs per org.
  store.pushJob("keyword", keyword.id, "2026-12-05", firstOrg.id);

  const app = createApiApp(store);
  const firstApi = request.agent(app);
  const secondApi = request.agent(app);
  await firstApi.post("/api/auth/login").send({ username: "first-poll", password: "password-1234" }).expect(200);
  await secondApi.post("/api/auth/login").send({ username: "second-poll", password: "password-1234" }).expect(200);
  return {
    app,
    store,
    firstOrgId: firstOrg.id,
    secondOrgId: secondOrg.id,
    firstApi,
    secondApi,
  };
}
