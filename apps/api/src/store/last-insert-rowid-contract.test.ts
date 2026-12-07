import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";
import type { Store } from "./types.js";
import { sqliteStoreDatabase } from "./sqlite-store-database.js";

/**
 * Contract tests for the `lastInsertRowid` semantics of the dual-engine Store.
 *
 * `INSERT ... ON CONFLICT DO NOTHING` is the store-layer "insert once per
 * natural key" idiom. When the conflict happens neither engine inserted a row,
 * and neither engine has an id to hand back:
 *
 *  - `PostgresDatabase` appends `RETURNING id`; PostgreSQL returns no row, so
 *    the shim reports `lastInsertRowid = 0` (never the existing row's id);
 *  - raw `node:sqlite` reports `changes = 0` but keeps the *connection's*
 *    previous rowid, i.e. the id of an unrelated row. `createStore()` normalises
 *    that to 0 (see `sqlite-store-database.ts`).
 *
 * The regression these tests pin down: "I have an id, therefore the row I want
 * exists" is wrong for a swallowed insert on either engine.
 */
describe("lastInsertRowid contract", () => {
  let db: DatabaseSync;
  let store: Store;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    store = createStore(db);
  });

  afterEach(() => {
    db.close();
  });

  it("reports no row id when SQLite swallows an insert on conflict", () => {
    db.exec("CREATE TABLE rowid_probe (id INTEGER PRIMARY KEY AUTOINCREMENT, natural_key TEXT NOT NULL UNIQUE)");
    const handle = sqliteStoreDatabase(db);
    const insert = handle.prepare(
      "INSERT INTO rowid_probe (natural_key) VALUES (?) ON CONFLICT DO NOTHING",
    );

    const first = insert.run("alpha");
    expect(first.changes).toBe(1);
    expect(Number(first.lastInsertRowid)).toBe(1);

    // A later, unrelated insert moves the connection's rowid. This is the value
    // raw node:sqlite keeps reporting after the conflict below.
    const unrelated = Number(db.prepare("INSERT INTO rowid_probe (natural_key) VALUES ('beta')").run().lastInsertRowid);
    expect(unrelated).toBe(2);

    const swallowed = insert.run("alpha");
    expect(swallowed.changes).toBe(0);
    expect(Number(swallowed.lastInsertRowid)).toBe(0);
    expect(Number(swallowed.lastInsertRowid)).not.toBe(unrelated);
  });

  it("hands back the existing row, never a stale id, for an idempotent agent run", () => {
    const session = store.createAgentSession({ orgId: 1, userId: 1, title: "first" });
    const input: Parameters<Store["createAgentRunOnce"]>[0] = {
      sessionId: session.id,
      orgId: 1,
      userId: 1,
      taskType: "general",
      input: "collect",
      model: "model-a",
      fallbackModel: "model-b",
      idempotencyKey: "run-key-1",
      requestFingerprint: "fingerprint-1",
    };

    const first = store.createAgentRunOnce(input);
    expect(first.created).toBe(true);
    expect(first.run.id).toBeGreaterThan(0);

    // Insert an unrelated agent run between the two calls: a leaked stale rowid
    // would resolve to this row instead of the idempotent run.
    const otherSession = store.createAgentSession({ orgId: 1, userId: 1, title: "other" });
    const other = store.createAgentRunOnce({
      ...input,
      sessionId: otherSession.id,
      idempotencyKey: "run-key-2",
      requestFingerprint: "fingerprint-2",
    });
    expect(other.run.id).not.toBe(first.run.id);

    const second = store.createAgentRunOnce(input);
    expect(second.created).toBe(false);
    expect(second.run.id).toBe(first.run.id);
    expect(second.run.id).not.toBe(other.run.id);
    expect(store.getAgentRun(second.run.id, 1)?.idempotencyKey).toBe("run-key-1");
    expect(store.listAgentRuns({ orgId: 1 })).toHaveLength(2);
  });

  it("returns the same queued job id when the deduplicating insert conflicts", () => {
    const first = store.pushJob("keyword", 42, "2026-06-11");
    expect(first.id).toBeGreaterThan(0);
    // Another slot in between: the stale-rowid trap would surface this id.
    const other = store.pushJob("keyword", 43, "2026-06-11");
    const second = store.pushJob("keyword", 42, "2026-06-11");

    expect(second.id).toBe(first.id);
    expect(second.id).not.toBe(other.id);
    expect(store.getJobStatus(second.id)).toMatchObject({ taskType: "keyword", targetId: 42 });
  });

  it("reuses the first daily KPI snapshot row instead of reporting a missing one", () => {
    const first = store.captureCompetitorDailyKpiSnapshot(1, "2026-06-11");
    const second = store.captureCompetitorDailyKpiSnapshot(1, "2026-06-11");
    expect(second).toEqual(first);
    const rows = db.prepare(
      "SELECT COUNT(*) AS total FROM amazon_competitor_daily_kpi_snapshot WHERE org_id = 1 AND snapshot_date = ?",
    ).get("2026-06-11") as { total: number };
    expect(rows.total).toBe(1);
  });

  it("keeps the event/task link stable across repeated links", () => {
    const event = store.upsertInsightEvent({
      id: "contract-event-1",
      eventDate: "2026-06-11",
      asin: "B0CONTRACT",
      brand: "BrandX",
      categoryId: null,
      keywordId: null,
      eventType: "PRICE_DROP",
      eventLevel: "P1",
      eventTitle: "降价",
      eventSummary: "对手降价",
      attributionTags: ["PRICE_DRIVEN"],
      evidence: { marketplace: "US", evidenceItems: [] },
      scoreTotal: 70,
      scoreLevel: "B",
      scoreBreakdown: { rankingScore: 0, productScore: 0, promoScore: 0, brandScore: 0, riskScore: 0, reasons: [] },
      suggestedAction: "关注",
      status: "TODO",
      reviewDueDate: null,
      reviewResult: null,
      userNote: null,
    } as unknown as Parameters<Store["upsertInsightEvent"]>[0]);
    const task = store.createTask({
      orgId: 1,
      sourceType: "insight_event",
      sourceId: event.id,
      title: "T",
      description: "",
      taskType: "price",
      priority: "P1",
    } as unknown as Parameters<Store["createTask"]>[0]);

    const first = store.linkEventToTask(event.id, task.id);
    const second = store.linkEventToTask(event.id, task.id);
    expect(second).toEqual(first);
    expect(first.eventId).toBe(event.id);
    expect(first.taskId).toBe(task.id);
    const links = db.prepare(
      "SELECT COUNT(*) AS total FROM insight_event_tasks WHERE event_id = ? AND task_id = ?",
    ).get(event.id, task.id) as { total: number };
    expect(links.total).toBe(1);
  });

  it("still reports the real id for an insert that did write a row", () => {
    const keyword = store.createKeyword({ orgId: 1, keyword: "usb hub", marketplace: "amazon.com" });
    expect(keyword.id).toBeGreaterThan(0);
    const task = store.createTask({
      orgId: 1,
      sourceType: "manual",
      sourceId: null,
      title: "manual",
      description: "",
      taskType: "price",
      priority: "P2",
    } as unknown as Parameters<Store["createTask"]>[0]);
    expect(task.id).toBeGreaterThan(0);
    const note = store.addTaskNote({ taskId: task.id, authorId: null, body: "note" });
    expect(note.id).toBeGreaterThan(0);
  });
});
