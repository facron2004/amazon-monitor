import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { InsightEventInput } from "@amazon-monitor/shared";
import { createStore, initSchema } from "../store.js";

describe("insight event store", () => {
  it("returns batched insight updates in input order and rolls back a failed final batch", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const org = store.createOrganization({ name: "Other insight org" });
      const event = sampleInsightEvent();
      store.upsertInsightEvent(event);
      store.updateInsightEventStatus(event.id, "WATCHING");
      store.updateInsightEventAssignee(event.id, "Alice");
      store.updateInsightEventNote(event.id, "Keep this note");

      const fillers = Array.from({ length: 21 }, (_, index) => ({ ...event, id: `filler-${index}` }));
      const written = store.upsertInsightEvents([
        { ...event, scoreTotal: 91 }, { ...event, orgId: org.id }, ...fillers, { ...event, scoreTotal: 92 }
      ]);
      expect(written.map((row) => row.id)).toEqual([
        event.id, `org:${org.id}|${event.id}`, ...fillers.map((row) => row.id), event.id
      ]);
      expect(written[0]).toMatchObject({ status: "WATCHING", assignee: "Alice", userNote: "Keep this note", scoreTotal: 91 });
      expect(written.at(-1)).toMatchObject({ status: "WATCHING", assignee: "Alice", userNote: "Keep this note", scoreTotal: 92 });
      expect(written[1]).toMatchObject({ orgId: org.id, status: event.status });

      db.exec(`CREATE TRIGGER reject_insight_batch BEFORE INSERT ON insight_events
        WHEN NEW.id = 'reject' BEGIN SELECT RAISE(ABORT, 'rejected insight'); END`);
      expect(() => store.upsertInsightEvents([
        { ...event, scoreTotal: 1 }, ...fillers, { ...event, id: "reject" }
      ])).toThrow("rejected insight");
      expect(store.getInsightEvent(event.id)).toEqual(written.at(-1));
    } finally {
      db.close();
    }
  });

  it("reads snapshot-diff candidates in the same priority order as the full event list", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const org = store.createOrganization({ name: "Other insight org" });
      const sample = sampleInsightEvent();
      const base = { ...sample, eventType: "LISTING_CHANGED" as const, updatedAt: "2026-06-19T08:00:00Z" };
      const candidates: InsightEventInput[] = [
        { ...base, id: "older", updatedAt: "2026-06-19T07:00:00Z", categoryId: null },
        { ...base, id: "level", eventLevel: "P1", scoreTotal: 99, categoryId: null },
        { ...base, id: "score", scoreTotal: 80, categoryId: null },
        { ...base, id: "tie-b", categoryId: null },
        { ...base, id: "tie-a" },
        { ...base, id: "rating", eventType: "RATING_DROP" },
        { ...base, id: "other-date", eventDate: "2026-06-18" },
        { ...base, id: "other-org", orgId: org.id, scoreTotal: 100 },
        { ...base, id: "other-asin", asin: "B0EXCLUDED", scoreTotal: 100 },
        sample
      ];
      for (const candidate of candidates) store.upsertInsightEvent(candidate);

      const filter = { orgId: 1, date: base.eventDate, asin: sample.asin! };
      const matches = store.findSnapshotDiffEventCandidates(1, filter.date, [filter.asin, "B0MISSING1", filter.asin]);
      const listingMatches = matches.filter((candidate) => candidate.eventType === "LISTING_CHANGED");
      expect(listingMatches.map((candidate) => candidate.id)).toEqual(
        store.listInsightEvents({ ...filter, eventType: "LISTING_CHANGED" }).map((event) => event.id)
      );
      expect(listingMatches[0]).toMatchObject({ id: "tie-a", categoryId: 1 });
      expect(matches.filter((candidate) => candidate.eventType === "RATING_DROP").map((candidate) => candidate.id)).toEqual(["rating"]);
      expect(store.findSnapshotDiffEventCandidates(1, filter.date, [])).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("migrates legacy watch states and allows the same ASIN in separate organizations", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE asin_watch_states (
        asin TEXT PRIMARY KEY,
        watch_level TEXT NOT NULL DEFAULT 'NORMAL',
        watch_reason TEXT,
        first_watch_date TEXT NOT NULL,
        last_event_date TEXT,
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO asin_watch_states
        (asin, watch_level, watch_reason, first_watch_date, last_event_date, note, created_at, updated_at)
      VALUES
        ('B0LEGACY01', 'CORE', 'Legacy priority', '2026-06-01', '2026-06-19', NULL, '2026-06-01', '2026-06-19');
    `);
    initSchema(db);
    const store = createStore(db);
    const secondOrg = store.createOrganization({ name: "Second watch org" });

    expect(store.listAsinWatchStates(1)).toEqual([
      expect.objectContaining({ orgId: 1, asin: "B0LEGACY01", watchLevel: "CORE" })
    ]);
    store.upsertAsinWatchState({
      orgId: secondOrg.id,
      asin: "B0LEGACY01",
      watchLevel: "POTENTIAL",
      watchReason: "Second organization research",
      firstWatchDate: "2026-06-20",
      lastEventDate: null,
      note: null
    });
    expect(store.listAsinWatchStates(secondOrg.id)).toEqual([
      expect.objectContaining({
        orgId: secondOrg.id,
        asin: "B0LEGACY01",
        watchLevel: "POTENTIAL"
      })
    ]);
    expect(store.listAsinWatchStates(secondOrg.id, ["B0MISSING1", "B0LEGACY01", "B0LEGACY01"])).toEqual(
      store.listAsinWatchStates(secondOrg.id)
    );
    expect(store.listAsinWatchStates(secondOrg.id, ["B0MISSING1"])).toEqual([]);
    expect(store.listAsinWatchStates(secondOrg.id, [])).toEqual([]);
  });

  it("persists insight events, preserves workflow state on upsert, and exposes review/watch queues", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const event = sampleInsightEvent();

    store.upsertInsightEvent(event);
    expect(store.listInsightEvents({ date: "2026-06-19" })).toHaveLength(1);

    expect(store.updateInsightEventStatus(event.id, "WATCHING")).toMatchObject({ status: "WATCHING" });
    expect(store.upsertInsightEvent({ ...event, scoreTotal: 91, scoreLevel: "S" }))
      .toMatchObject({ status: "WATCHING", scoreTotal: 91 });
    expect(store.updateInsightEventAssignee(event.id, "  Alice  ")).toMatchObject({ assignee: "Alice" });
    expect(store.upsertInsightEvent({ ...event, scoreTotal: 92, scoreLevel: "S" }))
      .toMatchObject({ assignee: "Alice", scoreTotal: 92 });
    store.upsertInsightEvent({
      ...event,
      id: "2026-06-19|category:1|asin:B0TEST0002|NEW_TOP50_ENTRY",
      asin: "B0TEST0002",
      eventTitle: "Bob owner event",
      status: "FOLLOWED",
      reviewDueDate: null,
      assignee: "Bob"
    });
    store.upsertInsightEvent({
      ...event,
      id: "2026-06-19|category:1|asin:B0TEST0003|NEW_TOP50_ENTRY",
      asin: "B0TEST0003",
      eventTitle: "Unassigned owner event",
      status: "FOLLOWED",
      reviewDueDate: null
    });
    expect(store.listInsightEvents({ date: "2026-06-19", assignee: "Alice" }).map((item) => item.id)).toEqual([event.id]);
    expect(store.listInsightEvents({ date: "2026-06-19", unassignedOnly: true }).map((item) => item.asin)).toEqual(["B0TEST0003"]);
    expect(store.updateInsightEventAssignee(event.id, " ")).toMatchObject({ assignee: null });

    expect(store.updateInsightEventNote(event.id, "跟进竞品价格")).toMatchObject({ userNote: "跟进竞品价格" });
    expect(store.updateInsightEventNote(event.id, "补充复盘观察")).toMatchObject({ userNote: "补充复盘观察" });
    expect(store.listInsightEventNotes(event.id).map((note) => note.note)).toEqual(["补充复盘观察", "跟进竞品价格"]);

    // 用户把事件标成 WATCHING 后,自动复盘队列不应再把它捞回——
    // 否则 markInsightEventReviewed 会把 WATCHING 强制刷成 REVIEW_PENDING/REVIEWED,
    // 用户的"观察中"决定会被悄悄覆盖。
    expect(store.listReviewDueEvents("2026-06-22")).toEqual([]);

    // 把状态退回到 TODO,事件应当重新进入 due 队列。
    store.updateInsightEventStatus(event.id, "TODO");
    expect(store.listReviewDueEvents("2026-06-22")[0]).toMatchObject({ id: event.id });
    expect(store.markInsightEventReviewed(event.id, "CONTINUING", "首次复盘仍在持续", "2026-06-26")).toMatchObject({
      status: "REVIEW_PENDING",
      reviewDueDate: "2026-06-26",
      reviewResult: "CONTINUING",
      userNote: "首次复盘仍在持续"
    });
    expect(store.listReviewDueEvents("2026-06-22")).toEqual([]);
    expect(store.listReviewDueEvents("2026-06-26")[0]).toMatchObject({ id: event.id });
    expect(store.markInsightEventReviewed(event.id, "CONFIRMED", "最终判断成立")).toMatchObject({
      status: "REVIEWED",
      reviewResult: "CONFIRMED",
      userNote: "最终判断成立"
    });

    const watchState = store.upsertAsinWatchState({
      asin: "B0TEST0001",
      watchLevel: "POTENTIAL",
      watchReason: "低 Review 高排名",
      firstWatchDate: "2026-06-19",
      lastEventDate: "2026-06-19",
      note: null
    });
    expect(watchState).toMatchObject({ asin: "B0TEST0001", watchLevel: "POTENTIAL" });
  });

  it("preserves user-set WATCHING/FOLLOWED/IGNORED status and existing note on auto-review", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const event = sampleInsightEvent();
    store.upsertInsightEvent(event);

    // 用户决定"已跟进"——即使 evaluator 通过 stale claim 或历史数据调用
    // markInsightEventReviewed,status 也不应被刷成 REVIEW_PENDING。
    store.updateInsightEventStatus(event.id, "FOLLOWED");
    store.updateInsightEventNote(event.id, "用户原备注");

    const reviewed = store.markInsightEventReviewed(event.id, "CONFIRMED", null, "2026-06-26");
    expect(reviewed).toMatchObject({
      status: "FOLLOWED",
      reviewResult: "CONFIRMED",
      reviewDueDate: "2026-06-26",
      userNote: "用户原备注" // note=null 没被错刷成 null
    });
  });

  it("keeps review writes scoped and rolls back the event when writing its note fails", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const otherOrganization = store.createOrganization({ name: "Other review organization" });
      const event = store.upsertInsightEvent(sampleInsightEvent());
      expect(store.markInsightEventReviewed(event.id, "CONFIRMED", "Wrong scope", null, otherOrganization.id)).toBeNull();
      expect(store.listInsightEventNotes(event.id)).toEqual([]);

      db.exec(`
        CREATE TRIGGER reject_review_note BEFORE INSERT ON insight_event_notes
        BEGIN
          SELECT RAISE(ABORT, 'review note rejected');
        END
      `);
      expect(() => store.markInsightEventReviewed(event.id, "CONFIRMED", "New note", "2026-06-26", event.orgId))
        .toThrow("review note rejected");
      expect(store.getInsightEvent(event.id)).toEqual(event);
      expect(store.listInsightEventNotes(event.id)).toEqual([]);

      db.exec("DROP TRIGGER reject_review_note");
      expect(store.markInsightEventReviewed(event.id, "CONFIRMED", "New note", "2026-06-26", event.orgId))
        .toMatchObject({ status: "REVIEW_PENDING", userNote: "New note", reviewDueDate: "2026-06-26" });
      expect(store.listInsightEventNotes(event.id).map((note) => note.note)).toEqual(["New note"]);
    } finally {
      db.close();
    }
  });

  it("normalizes whitespace-only note to null and does not insert a history row", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const event = sampleInsightEvent();
    store.upsertInsightEvent(event);
    store.updateInsightEventNote(event.id, "原始备注");
    // 用户清空了输入框,前端传 ""——不应该覆盖已有备注,也不应该写一条空 history
    store.updateInsightEventNote(event.id, "   ");
    expect(store.getInsightEvent(event.id)).toMatchObject({ userNote: "原始备注" });
    expect(store.listInsightEventNotes(event.id)).toHaveLength(1);
  });

  it("can merge events reviewed on the requested date into the daily workbench query", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const base = sampleInsightEvent();
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-22|category:1|asin:B0TODAY001|RANK_SURGE",
      eventDate: "2026-06-22",
      asin: "B0TODAY001",
      eventType: "RANK_SURGE",
      eventTitle: "Today signal",
      reviewDueDate: null
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|category:1|asin:B0OLDREV01|PRICE_DROP",
      eventDate: "2026-06-19",
      asin: "B0OLDREV01",
      eventType: "PRICE_DROP",
      eventTitle: "Reviewed old signal",
      status: "REVIEWED",
      reviewDueDate: null,
      reviewResult: "CONFIRMED",
      updatedAt: "2026-06-22T09:00:00.000Z"
    });

    expect(store.listInsightEvents({ date: "2026-06-22" }).map((event) => event.asin)).toEqual(["B0TODAY001"]);
    expect(store.listInsightEvents({ date: "2026-06-22", reviewResult: "CONFIRMED" })).toEqual([]);
    expect(store.listInsightEvents({ date: "2026-06-22", reviewedOnDate: true }).map((event) => event.asin)).toEqual([
      "B0TODAY001",
      "B0OLDREV01"
    ]);
    expect(store.listInsightEvents({ date: "2026-06-22", reviewedOnDate: true, reviewResult: "CONFIRMED" }).map((event) => event.asin)).toEqual([
      "B0OLDREV01"
    ]);
  });

  it("filters insight events by chart drilldown fields", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const base = sampleInsightEvent();

    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0PRICE|PRICE_DROP",
      asin: "B0PRICE",
      eventType: "PRICE_DROP",
      attributionTags: ["PRICE_DRIVEN"],
      evidence: { ...base.evidence, strategyTags: ["LOW_PRICE_RANKING"], currentRank: 18 }
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0COUPON|COUPON_ADDED",
      asin: "B0COUPON",
      eventType: "COUPON_ADDED",
      attributionTags: ["COUPON_DRIVEN"],
      evidence: { ...base.evidence, strategyTags: [], currentRank: 42 },
      status: "REVIEWED",
      reviewResult: "CONFIRMED"
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0WATCH|RANK_SURGE",
      asin: "B0WATCH",
      eventType: "RANK_SURGE",
      eventLevel: "P1",
      attributionTags: ["ORGANIC_STRENGTH"],
      evidence: { ...base.evidence, strategyTags: [], isCoreCompetitor: false }
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0NEWB|NEW_PRODUCT_BREAKOUT",
      asin: "B0NEWB",
      eventType: "NEW_PRODUCT_BREAKOUT",
      attributionTags: ["NEW_PRODUCT_PUSH"],
      evidence: { ...base.evidence, strategyTags: ["NEW_PRODUCT_MATRIX"], brandNewEntryCount: 2 }
    });
    store.upsertAsinWatchState({
      asin: "B0WATCH",
      watchLevel: "CORE",
      watchReason: "manual core watch",
      firstWatchDate: "2026-06-19",
      lastEventDate: "2026-06-19",
      note: null
    });

    expect(store.listInsightEvents({ date: "2026-06-19", attributionTag: "PRICE_DRIVEN" }).map((event) => event.asin)).toEqual(["B0PRICE"]);
    expect(store.listInsightEvents({ date: "2026-06-19", strategyTag: "COUPON_DEPENDENT" }).map((event) => event.asin)).toEqual(["B0COUPON"]);
    expect(store.listInsightEvents({ date: "2026-06-19", reviewResult: "CONFIRMED" }).map((event) => event.asin)).toEqual(["B0COUPON"]);
    expect(store.listInsightEvents({ date: "2026-06-19", coreOnly: true }).map((event) => event.asin)).toEqual(["B0WATCH"]);
    expect(store.listInsightEvents({ date: "2026-06-19", newBreakoutOnly: true }).map((event) => event.asin)).toEqual(["B0NEWB"]);
  });

  it("sorts insight events before pagination for Action Center workbench ranking", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const base = sampleInsightEvent();

    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0SCORE|RANK_SURGE",
      asin: "B0SCORE",
      eventLevel: "P2",
      scoreTotal: 99,
      evidence: { ...base.evidence, rankChange: 5, reviewCountChange: 3 },
      createdAt: "2026-06-19T01:00:00.000Z"
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0LEVEL|RANK_SURGE",
      asin: "B0LEVEL",
      eventLevel: "P0",
      scoreTotal: 40,
      evidence: { ...base.evidence, rankChange: 10, reviewCountChange: 4 },
      createdAt: "2026-06-19T02:00:00.000Z"
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0RANK|RANK_SURGE",
      asin: "B0RANK",
      eventLevel: "P1",
      scoreTotal: 60,
      evidence: { ...base.evidence, rankChange: 120, reviewCountChange: 5 },
      createdAt: "2026-06-19T03:00:00.000Z"
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0REVIEW|REVIEW_SPIKE",
      asin: "B0REVIEW",
      eventLevel: "P1",
      eventType: "REVIEW_SPIKE",
      scoreTotal: 70,
      evidence: { ...base.evidence, rankChange: 15, reviewCountChange: 88 },
      createdAt: "2026-06-19T04:00:00.000Z"
    });

    expect(store.listInsightEvents({ date: "2026-06-19", sortBy: "score", limit: 1 }).map((event) => event.asin)).toEqual(["B0SCORE"]);
    expect(store.listInsightEvents({ date: "2026-06-19", sortBy: "level", limit: 1 }).map((event) => event.asin)).toEqual(["B0LEVEL"]);
    expect(store.listInsightEvents({ date: "2026-06-19", sortBy: "rankChange", limit: 1 }).map((event) => event.asin)).toEqual(["B0RANK"]);
    expect(store.listInsightEvents({ date: "2026-06-19", sortBy: "reviewChange", limit: 1 }).map((event) => event.asin)).toEqual(["B0REVIEW"]);
    expect(store.listInsightEvents({ date: "2026-06-19", sortBy: "createdAt", limit: 1 }).map((event) => event.asin)).toEqual(["B0REVIEW"]);
    expect(store.listReviewDueEvents("2026-06-22", { sortBy: "rankChange", limit: 1 }).map((event) => event.asin)).toEqual(["B0RANK"]);
  });

  it("filters and paginates due review events as a first-class queue", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const base = sampleInsightEvent();

    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0DUEA|NEW_TOP50_ENTRY",
      asin: "B0DUEA",
      brand: "Acme",
      eventTitle: "Acme due event",
      assignee: "Alice",
      reviewDueDate: "2026-06-22",
      scoreTotal: 80
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-18|cat1|asin:B0DUEB|RANK_SURGE",
      eventDate: "2026-06-18",
      asin: "B0DUEB",
      brand: "Beta",
      eventType: "RANK_SURGE",
      eventLevel: "P1",
      eventTitle: "Beta due event",
      status: "REVIEW_PENDING",
      reviewDueDate: "2026-06-20",
      scoreTotal: 70
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0DONE|NEW_TOP50_ENTRY",
      asin: "B0DONE",
      brand: "Acme",
      eventTitle: "Followed event",
      status: "FOLLOWED",
      reviewDueDate: "2026-06-20"
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-19|cat1|asin:B0FUTURE|NEW_TOP50_ENTRY",
      asin: "B0FUTURE",
      brand: "Acme",
      eventTitle: "Future due event",
      reviewDueDate: "2026-06-23"
    });

    expect(store.listReviewDueEvents("2026-06-22").map((event) => event.asin)).toEqual(["B0DUEB", "B0DUEA"]);
    expect(store.listReviewDueEvents("2026-06-22", { brand: "Acme" }).map((event) => event.asin)).toEqual(["B0DUEA"]);
    expect(store.listReviewDueEvents("2026-06-22", { asin: "B0DUEB" }).map((event) => event.asin)).toEqual(["B0DUEB"]);
    expect(store.listReviewDueEvents("2026-06-22", { status: "REVIEW_PENDING" }).map((event) => event.asin)).toEqual(["B0DUEB"]);
    expect(store.listReviewDueEvents("2026-06-22", { level: "P1", eventType: "RANK_SURGE" }).map((event) => event.asin)).toEqual(["B0DUEB"]);
    expect(store.listReviewDueEvents("2026-06-22", { assignee: "Alice" }).map((event) => event.asin)).toEqual(["B0DUEA"]);
    expect(store.listReviewDueEvents("2026-06-22", { unassignedOnly: true }).map((event) => event.asin)).toEqual(["B0DUEB"]);
    expect(store.listReviewDueEvents("2026-06-22", { limit: 1, offset: 1 }).map((event) => event.asin)).toEqual(["B0DUEA"]);
  });

  it("claimReviewDueEvents atomically claims each due event to a single claim id, releases on demand, and reclaims after stale expiry", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const baseEvent = sampleInsightEvent();
    store.upsertInsightEvent({ ...baseEvent, id: "2026-06-19|cat1|asin:A|NEW_TOP50_ENTRY", asin: "A", eventTitle: "A" });
    store.upsertInsightEvent({ ...baseEvent, id: "2026-06-19|cat1|asin:B|NEW_TOP50_ENTRY", asin: "B", eventTitle: "B" });
    store.upsertInsightEvent({ ...baseEvent, id: "2026-06-19|cat1|asin:C|REVIEW_PENDING|DONE", asin: "C", eventTitle: "C", status: "REVIEWED", reviewDueDate: null });

    const claimedA = store.claimReviewDueEvents("2026-06-22", "claim-A");
    expect(claimedA.map((event) => event.asin).sort()).toEqual(["A", "B"]);

    // 第二个 claim_id 不应再拿到 A/B,因为第一次 claim 的 claim_id 还活着
    const claimedB = store.claimReviewDueEvents("2026-06-22", "claim-B");
    expect(claimedB).toEqual([]);

    // 释放 claim-A 后,claim-B 应该能重新拿到
    store.releaseReviewClaim("claim-A");
    const claimedC = store.claimReviewDueEvents("2026-06-22", "claim-C");
    expect(claimedC.map((event) => event.asin).sort()).toEqual(["A", "B"]);

    // 直接更新 claimed_at 到 2 小时前,模拟 evaluator 中途崩溃留下的 stale claim
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    db.prepare("UPDATE insight_review_claims SET claimed_at = ?").run(twoHoursAgo);
    const claimedD = store.claimReviewDueEvents("2026-06-22", "claim-D");
    expect(claimedD.map((event) => event.asin).sort()).toEqual(["A", "B"]);
  });

  it("claims due review events in queue priority order when a batch limit applies", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const base = sampleInsightEvent();

    store.upsertInsightEvent({
      ...base,
      id: "2026-06-18|cat1|asin:OLDEST|NEW_TOP50_ENTRY",
      asin: "OLDEST",
      eventTitle: "oldest due",
      eventLevel: "P2",
      reviewDueDate: "2026-06-18",
      scoreTotal: 40
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-20|cat1|asin:EARLYP2|NEW_TOP50_ENTRY",
      asin: "EARLYP2",
      eventTitle: "same date lower level",
      eventLevel: "P2",
      reviewDueDate: "2026-06-20",
      scoreTotal: 99
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-20|cat1|asin:EARLYP0|NEW_TOP50_ENTRY",
      asin: "EARLYP0",
      eventTitle: "same date higher level",
      eventLevel: "P0",
      reviewDueDate: "2026-06-20",
      scoreTotal: 50
    });
    store.upsertInsightEvent({
      ...base,
      id: "2026-06-22|cat1|asin:LATERP0|NEW_TOP50_ENTRY",
      asin: "LATERP0",
      eventTitle: "later high priority",
      eventLevel: "P0",
      reviewDueDate: "2026-06-22",
      scoreTotal: 100
    });

    expect(store.listReviewDueEvents("2026-06-22").map((event) => event.asin)).toEqual([
      "OLDEST",
      "EARLYP0",
      "EARLYP2",
      "LATERP0"
    ]);
    expect(store.claimReviewDueEvents("2026-06-22", "priority-claim", { limit: 2 }).map((event) => event.asin)).toEqual([
      "OLDEST",
      "EARLYP0"
    ]);
  });

  describe("listTopInsights", () => {
    it("returns top actionable events for the date, deduped by ASIN", () => {
      const db = new DatabaseSync(":memory:");
      initSchema(db);
      const store = createStore(db);

      // Two events for the same ASIN — only the higher-scoring one should surface
      store.upsertInsightEvent({
        ...sampleInsightEvent(),
        asin: "B0DUPE",
        eventTitle: "low",
        eventLevel: "P1",
        scoreTotal: 40
      });
      store.upsertInsightEvent({
        ...sampleInsightEvent(),
        id: "2026-06-19|cat1|asin:B0DUPE|COUPON",
        asin: "B0DUPE",
        eventTitle: "high",
        eventType: "COUPON_ADDED",
        eventLevel: "P0",
        scoreTotal: 90
      });

      // Core competitor rank surge should remain eligible for the P0/P1 feed.
      store.upsertInsightEvent({
        ...sampleInsightEvent(),
        id: "2026-06-19|cat1|asin:B0CORE|RANK",
        asin: "B0CORE",
        eventTitle: "core surge",
        eventType: "RANK_SURGE",
        eventLevel: "P1",
        evidence: { marketplace: "amazon.com", rankChange: 60, evidenceItems: [] }
      });

      // A brand-level event without ASIN should be excluded from the feed
      store.upsertInsightEvent({
        ...sampleInsightEvent(),
        id: "2026-06-19|cat1|BRAND",
        asin: null,
        eventTitle: "brand event",
        eventType: "BRAND_MATRIX_SURGE",
        eventLevel: "P0",
        scoreTotal: 99
      });

      const top = store.listTopInsights("2026-06-19", 3);
      const asins = top.map((event) => event.asin);
      // B0DUPE should appear exactly once (the high-scoring variant), B0CORE next, brand excluded
      expect(asins).toContain("B0DUPE");
      expect(asins.filter((asin) => asin === "B0DUPE")).toHaveLength(1);
      expect(asins).not.toContain(null);
      expect(top[0].asin).toBe("B0DUPE");
    });

    it("excludes events that are not actionable", () => {
      const db = new DatabaseSync(":memory:");
      initSchema(db);
      const store = createStore(db);

      store.upsertInsightEvent({
        ...sampleInsightEvent(),
        asin: "B0ACTIVE",
        eventTitle: "todo"
      });
      store.upsertInsightEvent({
        ...sampleInsightEvent(),
        id: "2026-06-19|cat1|asin:B0IGNORED|IGN",
        asin: "B0IGNORED",
        eventTitle: "ignored",
        status: "IGNORED"
      });
      for (const [index, status] of ["FOLLOWED", "REVIEWED", "CONVERTED_TO_TASK"] as const) {
        store.upsertInsightEvent({
          ...sampleInsightEvent(),
          id: `2026-06-19|cat1|asin:B0CLOSED${index}|${status}`,
          asin: `B0CLOSED${index}`,
          eventTitle: status,
          status
        });
      }
      store.upsertInsightEvent({
        ...sampleInsightEvent(),
        id: "2026-06-19|cat1|asin:B0P2|RANK",
        asin: "B0P2",
        eventTitle: "P2 event",
        eventLevel: "P2"
      });

      const top = store.listTopInsights("2026-06-19", 5);
      expect(top.map((event) => event.asin)).toEqual(["B0ACTIVE"]);
    });

    it("honors the limit parameter", () => {
      const db = new DatabaseSync(":memory:");
      initSchema(db);
      const store = createStore(db);

      for (let i = 0; i < 8; i += 1) {
        store.upsertInsightEvent({
          ...sampleInsightEvent(),
          id: `2026-06-19|cat1|asin:B0${i}|RANK`,
          asin: `B0${i}`,
          eventTitle: `event ${i}`,
          scoreTotal: 80 - i,
          eventLevel: "P1"
        });
      }
      const top = store.listTopInsights("2026-06-19", 3);
      expect(top).toHaveLength(3);
    });

    it("filters by marketplace, category, brand, and assignee and lists complete options", () => {
      const db = new DatabaseSync(":memory:");
      initSchema(db);
      const store = createStore(db);
      const base = sampleInsightEvent();

      store.upsertInsightEvent({ ...base, assignee: "Mia" });
      store.upsertInsightEvent({
        ...base,
        id: "2026-06-19|category:1|asin:B0DEICE001|RANK_SURGE",
        asin: "B0DEICE001",
        evidence: { ...base.evidence, marketplace: "amazon.de" },
        assignee: "Mia"
      });
      store.upsertInsightEvent({
        ...base,
        id: "2026-06-19|category:2|asin:B0USFAN001|RANK_SURGE",
        asin: "B0USFAN001",
        brand: "Breezo",
        categoryId: 2,
        evidence: {
          ...base.evidence,
          marketplace: "amazon.com",
          categoryName: "Fans"
        },
        assignee: "Leo"
      });
      store.upsertInsightEvent({
        ...base,
        id: "2026-06-19|category:3|asin:B0HIDDEN01|RANK_SURGE",
        asin: "B0HIDDEN01",
        brand: "Hidden",
        eventLevel: "P2",
        evidence: {
          ...base.evidence,
          marketplace: "amazon.co.uk",
          categoryName: "Hidden Category"
        },
        assignee: "Nora"
      });

      expect(store.listTopInsights("2026-06-19", 5, { marketplace: "amazon.de" }).map((event) => event.asin))
        .toEqual(["B0DEICE001"]);
      expect(store.listTopInsights("2026-06-19", 5, { categoryName: "Fans" }).map((event) => event.asin))
        .toEqual(["B0USFAN001"]);
      expect(store.listTopInsights("2026-06-19", 5, { brand: "Acme", assignee: "Mia" })).toHaveLength(2);
      expect(store.listTopInsightFilterOptions("2026-06-19")).toEqual({
        marketplaces: ["amazon.com", "amazon.de"],
        categoryNames: ["Fans", "Ice Makers"],
        brands: ["Acme", "Breezo"],
        assignees: ["Leo", "Mia"]
      });
    });
  });
});

function sampleInsightEvent(): InsightEventInput {
  return {
    id: "2026-06-19|category:1|asin:B0TEST0001|NEW_TOP50_ENTRY",
    eventDate: "2026-06-19",
    asin: "B0TEST0001",
    brand: "Acme",
    categoryId: 1,
    keywordId: null,
    eventType: "NEW_TOP50_ENTRY",
    eventLevel: "P0",
    eventTitle: "【新进 Top50】Acme B0TEST0001 进入 #20",
    eventSummary: "发生了什么：BSR 未上榜 -> #20。",
    attributionTags: ["NEW_PRODUCT_PUSH"],
    evidence: {
      marketplace: "amazon.com",
      categoryName: "Ice Makers",
      currentRank: 20,
      previousRank: null,
      evidenceItems: ["BSR 未上榜 -> #20"]
    },
    scoreTotal: 88,
    scoreLevel: "S",
    scoreBreakdown: {
      rankingScore: 35,
      productScore: 25,
      promoScore: 8,
      brandScore: 10,
      riskScore: 10,
      reasons: ["排名分 35"]
    },
    suggestedAction: "加入观察",
    status: "TODO",
    reviewDueDate: "2026-06-22",
    reviewResult: null,
    userNote: null
  };
}
