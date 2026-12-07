import { DatabaseSync } from "node:sqlite";
import type { Request } from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionContext } from "@amazon-monitor/shared";
import { createApiApp } from "../server.js";
import { createStore, initSchema } from "../store.js";
import { requireSessionContext, requireSessionOrganizationId } from "./session-scope.js";

/**
 * `sessionOrganizationId()` used to be copied into six route modules, each ending with
 * `?? 1`: an anonymous request silently read/wrote organization 1. These tests pin the
 * fail-closed replacement — no session means 401, never a default organization.
 */
const sessionContext = {
  organization: { id: 7, name: "Scoped org" },
  user: { id: 3, username: "scoped", role: "admin" }
} as unknown as SessionContext;

describe("session-scope", () => {
  it("rejects a request without a session with a 401 instead of defaulting to org 1", () => {
    const anonymous = {} as unknown as Request;
    expect(() => requireSessionOrganizationId(anonymous)).toThrow(/Unauthorized/);
    expect(() => requireSessionContext(anonymous)).toThrow(
      expect.objectContaining({ statusCode: 401 })
    );
  });

  it("returns the organization of an authenticated request", () => {
    const authenticated = { sessionContext } as unknown as Request;
    expect(requireSessionOrganizationId(authenticated)).toBe(7);
    expect(requireSessionContext(authenticated)).toBe(sessionContext);
  });

  it("does not fall back to organization 1 when the session organization id is 0", () => {
    const zeroOrg = {
      sessionContext: { ...sessionContext, organization: { id: 0, name: "Zero" } }
    } as unknown as Request;
    expect(requireSessionOrganizationId(zeroOrg)).toBe(0);
  });
});

describe("anonymous requests can no longer reach a business organization", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  it("answers 401 for the routes that used the `?? 1` fallback", async () => {
    const app = createApiApp(createStore(db));
    for (const path of [
      "/api/categories",
      "/api/category-signals",
      "/api/bsr/categories",
      "/api/action-insights",
      "/api/notifications/schedules",
      "/api/collect/freshness",
      "/api/collect/queue-stats",
      "/api/alerts",
      "/api/changes",
      "/api/task-logs"
    ]) {
      const response = await request(app).get(path);
      expect(response.status, `${path} must require a session`).toBe(401);
      expect(response.body).toEqual({ message: "Unauthorized" });
    }
  });

  it("still serves the same routes to a signed-in user", async () => {
    const app = createApiApp(createStore(db));
    const api = request.agent(app);
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    for (const path of [
      "/api/categories",
      "/api/bsr/categories",
      "/api/notifications/schedules",
      "/api/collect/freshness",
      "/api/alerts"
    ]) {
      await api.get(path).expect(200);
    }
  });

  it("rejects an anonymous write before the handler runs", async () => {
    const app = createApiApp(createStore(db));
    const response = await request(app)
      .post("/api/notifications/schedules")
      .send({ name: "anon", channel: "email", target: "ops@example.com", sendTime: "09:30" });
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ message: "Unauthorized" });
  });
});
