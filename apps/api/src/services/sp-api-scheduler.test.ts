import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, initSchema } from "../store.js";
import type { Store } from "../store/types.js";
import { encryptSpApiCredentials } from "./sp-api-credentials.js";
import { enqueueScheduledSpApiSyncs } from "./sp-api-scheduler.js";

let db: DatabaseSync;
let store: Store;
const originalConnectorEnabled = process.env.SP_API_CONNECTOR_ENABLED;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  initSchema(db);
  store = createStore(db);
  process.env.DATA_SOURCE_CREDENTIALS_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.SP_API_CONNECTOR_ENABLED = "true";
});

afterEach(() => {
  restoreEnv("SP_API_CONNECTOR_ENABLED", originalConnectorEnabled);
  db.close();
});

describe("SP-API scheduler", () => {
  it("does not enqueue periodic runs while the connector is disabled", () => {
    setupConnectedSource();
    process.env.SP_API_CONNECTOR_ENABLED = "false";

    expect(enqueueScheduledSpApiSyncs(store, "sales_daily", new Date("2026-07-28T12:10:00.000Z"))).toBe(0);
    expect(store.listDataSourceSyncRuns({ orgId: 1, dataSourceId: 1 })).toEqual([]);
    expect(queueCount()).toBe(0);
  });

  it("queues one idempotent D-1 Sales run per linked marketplace", () => {
    const source = setupConnectedSource();
    const now = new Date("2026-07-28T12:10:00.000Z");

    expect(enqueueScheduledSpApiSyncs(store, "sales_daily", now)).toBe(1);
    expect(enqueueScheduledSpApiSyncs(store, "sales_daily", now)).toBe(1);

    expect(store.listDataSourceSyncRuns({ orgId: 1, dataSourceId: source.id })).toEqual([
      expect.objectContaining({
        operation: "sp_api_sales_traffic_daily_sync",
        domain: "sales_traffic",
        mode: "incremental",
        marketplaces: ["US"],
        requestedFromDate: "2026-07-27",
        requestedToDate: "2026-07-27"
      })
    ]);
    expect(queueCount()).toBe(1);
  });

  it("uses a 30-minute FBA bucket and a daily full-reconcile idempotency window", () => {
    const source = setupConnectedSource();
    const now = new Date("2026-07-28T12:44:00.000Z");

    expect(enqueueScheduledSpApiSyncs(store, "fba_incremental", now)).toBe(1);
    expect(enqueueScheduledSpApiSyncs(store, "fba_incremental", new Date("2026-07-28T12:59:00.000Z"))).toBe(1);
    expect(enqueueScheduledSpApiSyncs(store, "fba_full", now)).toBe(1);

    expect(store.listDataSourceSyncRuns({ orgId: 1, dataSourceId: source.id })).toEqual([
      expect.objectContaining({ operation: "sp_api_fba_inventory_full_reconcile", mode: "full" }),
      expect.objectContaining({ operation: "sp_api_fba_inventory_incremental_sync", mode: "incremental" })
    ]);
    expect(queueCount()).toBe(2);
  });

  it("counts linked stores while queuing each marketplace once in business-date order", () => {
    setupConnectedSource(["amazon.com", "amazon.de", "US", "amazon.co.jp", "DE"]);
    const now = new Date("2026-07-28T03:00:00.000Z");

    expect(enqueueScheduledSpApiSyncs(store, "sales_daily", now)).toBe(5);
    expect(enqueueScheduledSpApiSyncs(store, "sales_daily", now)).toBe(5);

    expect(db.prepare(`SELECT q.date, r.marketplaces_json FROM amazon_collect_job_queue q
      JOIN data_source_sync_runs r ON r.id = q.target_id
      WHERE q.task_type = 'data_source_sync' ORDER BY q.id`).all()).toEqual([
      { date: "2026-07-26", marketplaces_json: '["US"]' },
      { date: "2026-07-27", marketplaces_json: '["DE"]' },
      { date: "2026-07-27", marketplaces_json: '["JP"]' }
    ]);
  });

  it("reuses saved run IDs when a schedule is retried after queue insertion fails", () => {
    const source = setupConnectedSource(["amazon.com", "amazon.de"]);
    const now = new Date("2026-07-28T12:10:00.000Z");
    const enqueue = vi.spyOn(store, "pushJobs").mockImplementationOnce(() => { throw new Error("queue unavailable"); });

    expect(() => enqueueScheduledSpApiSyncs(store, "sales_daily", now)).toThrow("queue unavailable");
    expect(queueCount()).toBe(0);
    const ids = store.listDataSourceSyncRuns({ orgId: 1, dataSourceId: source.id }).map((run) => run.id);
    expect(ids).toHaveLength(2);
    enqueue.mockRestore();

    expect(enqueueScheduledSpApiSyncs(store, "sales_daily", now)).toBe(2);
    expect(store.listDataSourceSyncRuns({ orgId: 1, dataSourceId: source.id }).map((run) => run.id)).toEqual(ids);
    expect(db.prepare("SELECT target_id FROM amazon_collect_job_queue ORDER BY target_id DESC").all())
      .toEqual(ids.map((id) => ({ target_id: id })));
    expect(store.getDataSource(source.id)?.syncStatus).toBe("pending");
  });
});

function setupConnectedSource(marketplaces = ["amazon.com"]) {
  const source = store.createDataSource({
    orgId: 1,
    name: `Scheduled source ${Date.now()}`,
    sourceType: "amazon_sp_api",
    status: "connected"
  });
  const commerceStores = marketplaces.map((marketplace, index) => store.createCommerceStore({
    orgId: 1,
    name: `Scheduled store ${index}`,
    marketplace,
    sellerId: `SCHEDULED-SELLER-${index}`
  }));
  store.replaceSpApiConnection({
    orgId: 1,
    dataSourceId: source.id,
    region: "NA",
    commerceStoreIds: commerceStores.map((item) => item.id),
    encryptedCredentials: encryptSpApiCredentials({
      lwaClientId: "scheduler-client",
      lwaClientSecret: "scheduler-secret",
      lwaRefreshToken: "scheduler-refresh"
    }, { orgId: 1, dataSourceId: source.id })
  });
  return source;
}

function queueCount(): number {
  return (db.prepare(
    "SELECT COUNT(*) AS count FROM amazon_collect_job_queue WHERE org_id = ? AND task_type = ?"
  ).get(1, "data_source_sync") as { count: number }).count;
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
