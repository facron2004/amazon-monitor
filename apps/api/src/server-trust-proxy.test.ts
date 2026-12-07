import { DatabaseSync } from "node:sqlite";
import type { Express, Request, Response } from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiApp, resolveTrustProxySetting } from "./server.js";
import { createStore, initSchema } from "./store.js";

/**
 * `trust proxy` used to be absent, so behind a reverse proxy every request carried the
 * proxy's socket address: the login limiter (10/15min) shared one global bucket and ten
 * failed logins locked the whole deployment out. It is now an explicit opt-in.
 */
describe("resolveTrustProxySetting", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["0", false],
    ["false", false],
    ["off", false],
    [" no ", false],
    ["true", 1],
    ["on", 1],
    ["yes", 1],
    ["1", 1],
    ["3", 3],
    ["  2  ", 2],
    ["10", 10]
  ])("maps %s to %s", (raw, expected) => {
    expect(resolveTrustProxySetting(raw)).toBe(expected);
  });

  it.each(["11", "-1", "0.5", "loopback", "*", "10.0.0.0/8"])("rejects the unsupported value %s", (raw) => {
    expect(() => resolveTrustProxySetting(raw)).toThrow(/TRUST_PROXY/);
  });
});

describe("api app trust proxy", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    vi.stubEnv("TRUST_PROXY", "");
  });

  afterEach(() => {
    db.close();
    vi.unstubAllEnvs();
  });

  function appWith(options: Parameters<typeof createApiApp>[1] = {}): Express {
    return createApiApp(createStore(db), options);
  }

  function exposeClientIp(app: Express): void {
    app.get("/api/__test/client-ip", (req: Request, res: Response) => {
      res.json({ ip: req.ip ?? null });
    });
  }

  it("stays off by default so X-Forwarded-For cannot spoof the rate-limit identity", async () => {
    const app = appWith();
    expect(app.get("trust proxy")).toBe(false);

    exposeClientIp(app);
    const response = await request(app)
      .get("/api/__test/client-ip")
      .set("X-Forwarded-For", "203.0.113.7")
      .expect(200);
    expect(response.body.ip).not.toBe("203.0.113.7");
  });

  it("honours one trusted hop when TRUST_PROXY=1", async () => {
    vi.stubEnv("TRUST_PROXY", "1");
    const app = appWith();
    expect(app.get("trust proxy")).toBe(1);

    exposeClientIp(app);
    const response = await request(app)
      .get("/api/__test/client-ip")
      .set("X-Forwarded-For", "203.0.113.7")
      .expect(200);
    expect(response.body.ip).toBe("203.0.113.7");
  });

  it("accepts a hop count in the option (highest precedence)", () => {
    vi.stubEnv("TRUST_PROXY", "1");
    const app = appWith({ trustProxy: "2" });
    expect(app.get("trust proxy")).toBe(2);
  });

  it("fails fast on an unsupported value instead of silently mis-scoping the limiters", () => {
    expect(() => appWith({ trustProxy: "loopback" })).toThrow(/TRUST_PROXY/);
    vi.stubEnv("TRUST_PROXY", "99");
    expect(() => appWith()).toThrow(/TRUST_PROXY/);
  });
});
