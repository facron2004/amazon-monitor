import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createCategorySnapshotStore } from "./category-snapshot-store.js";
import { categorySchemaSql } from "./schema/category-schema.js";
import { monitorSchemaSql } from "./schema/monitor-schema.js";

it("requires three strictly improving ranks in the requested category and organization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(monitorSchemaSql);
    db.exec(categorySchemaSql);
    const addCategory = db.prepare(`INSERT INTO amazon_bestseller_category_monitor
      (id, org_id, name, marketplace, category_url) VALUES (?, ?, 'Ice Makers', 'amazon.com', 'https://www.amazon.com/Best-Sellers/zgbs')`);
    addCategory.run(1, 1);
    addCategory.run(2, 2);
    const add = db.prepare(`INSERT INTO amazon_bestseller_rank_snapshot
      (category_id, asin, snapshot_date, rank_no, review_count, title, marketplace, category_name)
      VALUES (?, ?, ?, ?, ?, 'Ice Maker', 'amazon.com', 'Ice Makers')`);
    const first = "2026-11-28";
    const second = "2026-11-29";
    const third = "2026-11-30";

    add.run(1, "RISING", first, 10, 500);
    add.run(1, "RISING", first, 40, 10000);
    add.run(1, "RISING", second, 30, 501);
    add.run(1, "RISING", third, 20, null);
    add.run(1, "NOT_RISING", first, 40, 500);
    add.run(1, "NOT_RISING", second, 30, 500);
    add.run(1, "NOT_RISING", second, 50, 500);
    add.run(1, "NOT_RISING", third, 20, 500);
    add.run(1, "UNCHANGED", first, 40, 500);
    add.run(1, "UNCHANGED", second, 30, 500);
    add.run(1, "UNCHANGED", third, 30, 500);
    add.run(1, "GAP", "2026-11-27", 50, 500);
    add.run(1, "GAP", first, 40, 500);
    add.run(1, "GAP", third, 20, 500);
    add.run(2, "GAP", first, 40, 500);
    add.run(2, "GAP", second, 30, 500);
    add.run(2, "GAP", third, 20, 500);

    const store = createCategorySnapshotStore(db);
    expect(store.getCategoryThreeDayRisingAsins(1, third, 1)).toEqual(new Set(["RISING"]));
    expect(store.getCategoryThreeDayRisingAsins(1, third, 2)).toEqual(new Set());
    expect(store.getCategoryThreeDayRisingAsins(2, third, 2)).toEqual(new Set(["GAP"]));
  } finally {
    db.close();
  }
});
