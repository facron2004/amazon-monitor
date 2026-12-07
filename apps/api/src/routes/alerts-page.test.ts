import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { AlertLog } from "@amazon-monitor/shared";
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

function alert(index: number, overrides: Partial<AlertLog> = {}): AlertLog {
  return {
    alertDate: "2026-12-07",
    alertType: index % 2 === 0 ? "price_drop" : "rank_drop",
    alertLevel: "high",
    keyword: `keyword-${index}`,
    asin: `B0${String(index).padStart(8, "0")}`,
    title: `Alert ${index}`,
    brand: null,
    alertContent: `Alert ${index}`,
    oldValue: null,
    newValue: null,
    status: "pending",
    ...overrides
  };
}

describe("alerts page API", () => {
  it("returns filtered totals and real pagination", async () => {
    const items = Array.from({ length: 25 }, (_, index) => alert(index));
    items.push(...Array.from({ length: 5 }, (_, index) => alert(100 + index, { alertLevel: "critical", status: "viewed" })));
    store.insertAlerts(items, 1);
    const otherOrg = store.createOrganization({ name: "Other" });
    store.insertAlerts([alert(999)], otherOrg.id);

    const api = request.agent(app);
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    const response = await api.get("/api/alerts/page")
      .query({ date: "2026-12-07", status: "pending", level: "high", limit: 10, offset: 20 })
      .expect(200);
    expect(response.body).toMatchObject({ total: 25, limit: 10, offset: 20 });
    expect(response.body.items).toHaveLength(5);
    expect(response.body.items.every((item: AlertLog) => item.status === "pending" && item.alertLevel === "high")).toBe(true);

    const exact = await api.get("/api/alerts/page")
      .query({ date: "2026-12-07", asin: items[0].asin })
      .expect(200);
    expect(exact.body.total).toBe(1);
    expect(exact.body.items[0].asin).toBe(items[0].asin);
  });
});
