import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { initSchema, createStore } from "../store.js";
import { loadCategorySnapshotContexts } from "./category-snapshot-context.js";

interface SnapshotSeed {
  asin: string;
  date: string;
  rank: number;
}

function seedSnapshots(db: DatabaseSync, categoryId: number, snapshots: SnapshotSeed[]): void {
  const insert = db.prepare(`INSERT INTO amazon_bestseller_rank_snapshot
    (category_id, asin, snapshot_date, rank_no, review_count, title, marketplace, category_name)
    VALUES (?, ?, ?, ?, 10, 'Ice Maker', 'amazon.com', 'Ice Makers')`);
  for (const snapshot of snapshots) {
    insert.run(categoryId, snapshot.asin, snapshot.date, snapshot.rank);
  }
}

function contextAt(
  db: DatabaseSync,
  categoryId: number,
  asin: string,
  date: string,
  orgId?: number
): NonNullable<ReturnType<typeof loadCategorySnapshotContexts> extends Map<string, infer Value> ? Value : never> {
  const value = loadCategorySnapshotContexts(db, categoryId, date, orgId).get(`amazon.com:${asin}`);
  if (!value) throw new Error(`no context for ${asin} on ${date}`);
  return value;
}

describe("loadCategorySnapshotContexts", () => {
  it("keeps the seven-day reference rank falling back outside the window and the previous rank on the highest id", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      seedSnapshots(db, 1, [
        // 49 days before the queried date: the only snapshot at or before date-7.
        { asin: "B0FALLBACK1", date: "2026-06-01", rank: 40 },
        // Two rows on date-1: the highest id (last insert) has to win, not the best rank.
        { asin: "B0FALLBACK1", date: "2026-07-19", rank: 30 },
        { asin: "B0FALLBACK1", date: "2026-07-19", rank: 35 },
        { asin: "B0FALLBACK1", date: "2026-07-20", rank: 15 }
      ]);

      const context = loadCategorySnapshotContexts(db, 1, "2026-07-20").get("amazon.com:B0FALLBACK1");
      expect(context).toEqual({
        competitorPoolStatus: "missing",
        previousRank: 35,
        // date-7 is 2026-07-13; nothing lies inside [2026-07-13, 2026-07-20], so the
        // reference rank degrades to the newest snapshot before the window.
        sevenDayReferenceRank: 40,
        sevenDayRankChange: 25,
        firstListedDate: "2026-06-01",
        daysListed: 3,
        isNewListing: false
      });
    } finally {
      db.close();
    }
  });

  it("counts the first listed date and distinct snapshot days over the whole history", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      seedSnapshots(db, 1, [
        { asin: "B0HISTORY01", date: "2026-07-01", rank: 50 },
        { asin: "B0HISTORY01", date: "2026-07-02", rank: 45 },
        { asin: "B0HISTORY01", date: "2026-07-02", rank: 44 },
        { asin: "B0HISTORY01", date: "2026-07-03", rank: 30 }
      ]);
      // A different category must not leak into the stats.
      db.prepare(`INSERT INTO amazon_bestseller_rank_snapshot
        (category_id, asin, snapshot_date, rank_no, review_count, title, marketplace, category_name)
        VALUES (2, 'B0HISTORY01', ?, 99, 10, 'Ice Maker', 'amazon.com', 'Ice Makers')`).run("2026-06-01");

      const context = contextAt(db, 1, "B0HISTORY01", "2026-07-03");
      expect(context.firstListedDate).toBe("2026-07-01");
      expect(context.daysListed).toBe(3);
      expect(context.isNewListing).toBe(true);
      expect(context.previousRank).toBe(44);
      expect(context.sevenDayReferenceRank).toBeNull();
    } finally {
      db.close();
    }
  });

  it("scopes the competitor pool status to the requested organization", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const first = store.createOrganization({ name: "First org" });
      const second = store.createOrganization({ name: "Second org" });
      seedSnapshots(db, 1, [{ asin: "B0POOLSCOP1", date: "2026-07-03", rank: 10 }]);
      const addPool = db.prepare(
        "INSERT INTO amazon_competitor_pool (org_id, asin, marketplace, status, source_type) VALUES (?, 'B0POOLSCOP1', 'amazon.com', ?, 'category')"
      );
      addPool.run(first.id, 1);
      addPool.run(second.id, 0);

      expect(loadCategorySnapshotContexts(db, 1, "2026-07-03", first.id).get("amazon.com:B0POOLSCOP1")?.competitorPoolStatus)
        .toBe("active");
      expect(loadCategorySnapshotContexts(db, 1, "2026-07-03", second.id).get("amazon.com:B0POOLSCOP1")?.competitorPoolStatus)
        .toBe("ignored");
      expect(loadCategorySnapshotContexts(db, 1, "2026-07-03", 999)
        .get("amazon.com:B0POOLSCOP1")?.competitorPoolStatus).toBe("missing");
    } finally {
      db.close();
    }
  });
});
