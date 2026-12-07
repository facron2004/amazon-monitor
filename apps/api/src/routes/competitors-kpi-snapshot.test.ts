import { DatabaseSync } from "node:sqlite";
import { isoDate } from "@amazon-monitor/shared";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApiApp } from "../server.js";
import { createStore, initSchema } from "../store.js";

/**
 * `GET /api/competitors/kpis` used to rebuild and rewrite the day's snapshot on
 * every view switch — a read endpoint that re-mapped the whole competitor pool
 * and issued a write, for a 184-byte response. The capture is now "ensure":
 * the first visit of the day persists the snapshot, later visits only read it.
 */
describe("competitor daily KPI snapshot capture", () => {
  it("writes the day's snapshot once and never rewrites it on repeat reads", async () => {
    const { api, db, store, orgId } = await setupAuthenticatedApi();
    store.createManualCompetitor(
      { asin: "B0KPIONE01", marketplace: "amazon.com", title: "First competitor" },
      orgId,
    );

    const first = await api.get("/api/competitors/kpis").expect(200);
    expect(first.body.current).toMatchObject({ date: isoDate(), total: 1, key: 0 });
    const captured = readCapturedRow(db, orgId, isoDate());
    expect(captured.total).toBe(1);

    // A competitor collected after the day's first visit must not rewrite the
    // frozen snapshot: the second read returns the same numbers and the row
    // keeps its original captured_at.
    store.createManualCompetitor(
      { asin: "B0KPIONE02", marketplace: "amazon.com", title: "Later competitor" },
      orgId,
    );

    const second = await api.get("/api/competitors/kpis").expect(200);
    expect(second.body).toEqual(first.body);
    expect(readCapturedRow(db, orgId, isoDate())).toEqual(captured);
    expect(countSnapshots(db, orgId)).toBe(1);
  });

  it("skips the pool scan and the write once today's snapshot exists", async () => {
    const { db, store, orgId } = await setupAuthenticatedApi();
    store.createManualCompetitor(
      { asin: "B0KPISTMT1", marketplace: "amazon.com", title: "Statement competitor" },
      orgId,
    );

    const executed: string[] = [];
    const originalPrepare = db.prepare.bind(db);
    const prepareSpy = vi
      .spyOn(db, "prepare")
      .mockImplementation((sql: string) => {
        executed.push(sql);
        return originalPrepare(sql);
      });
    try {
      const first = store.captureCompetitorDailyKpiSnapshot(orgId, isoDate());
      expect(executed.filter(isPoolRead)).not.toHaveLength(0);
      expect(executed.filter(isKpiWrite)).toHaveLength(1);

      executed.length = 0;
      const second = store.captureCompetitorDailyKpiSnapshot(orgId, isoDate());
      expect(second).toEqual(first);
      // Second visit of the day: one indexed read, no pool scan, no write.
      expect(executed.filter(isPoolRead)).toHaveLength(0);
      expect(executed.filter(isKpiWrite)).toHaveLength(0);
      expect(executed).toHaveLength(1);
    } finally {
      prepareSpy.mockRestore();
    }
  });

  it("keeps each organization's snapshot separate", async () => {
    const { api, store, orgId } = await setupAuthenticatedApi();
    const secondOrg = store.createOrganization({ name: "Second KPI org" });
    store.createUser({
      orgId: secondOrg.id,
      username: "second-operator",
      password: "password-1234",
      role: "operator",
    });
    const secondApi = request.agent(createApiApp(store));
    await secondApi
      .post("/api/auth/login")
      .send({ username: "second-operator", password: "password-1234" })
      .expect(200);

    store.createManualCompetitor(
      { asin: "B0KPISAME1", marketplace: "amazon.com", title: "Only in first org" },
      orgId,
    );
    store.createManualCompetitor(
      { asin: "B0KPISAME1", marketplace: "amazon.com", title: "Only in second org" },
      secondOrg.id,
    );
    store.createManualCompetitor(
      { asin: "B0KPISAME2", marketplace: "amazon.com", title: "Second org only" },
      secondOrg.id,
    );

    const first = await api.get("/api/competitors/kpis").expect(200);
    const second = await secondApi.get("/api/competitors/kpis").expect(200);

    expect(first.body.current.total).toBe(1);
    expect(second.body.current.total).toBe(2);
  });
});

function isPoolRead(sql: string): boolean {
  return /from amazon_competitor_pool/i.test(sql) || /from asin_watch_states/i.test(sql);
}

function isKpiWrite(sql: string): boolean {
  return /insert into amazon_competitor_daily_kpi_snapshot/i.test(sql);
}

function readCapturedRow(
  db: DatabaseSync,
  orgId: number,
  date: string,
): { total: number; captured_at: string } {
  const row = db
    .prepare(
      `SELECT total_count AS total, captured_at
       FROM amazon_competitor_daily_kpi_snapshot
       WHERE org_id = ? AND snapshot_date = ?`,
    )
    .get(orgId, date) as { total: number; captured_at: string } | undefined;
  if (!row) throw new Error(`no KPI snapshot for org ${orgId} on ${date}`);
  return row;
}

function countSnapshots(db: DatabaseSync, orgId: number): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS rows FROM amazon_competitor_daily_kpi_snapshot WHERE org_id = ?",
    )
    .get(orgId) as { rows: number };
  return row.rows;
}

async function setupAuthenticatedApi() {
  const db = new DatabaseSync(":memory:");
  initSchema(db);
  const store = createStore(db);
  const organization = store.createOrganization({ name: "KPI snapshot org" });
  store.createUser({
    orgId: organization.id,
    username: "kpi-operator",
    password: "password-1234",
    role: "operator",
  });
  const api = request.agent(createApiApp(store));
  await api
    .post("/api/auth/login")
    .send({ username: "kpi-operator", password: "password-1234" })
    .expect(200);
  return { api, db, store, orgId: organization.id };
}
