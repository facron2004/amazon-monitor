import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createCompetitorStore } from "./competitor-store.js";
import { keywordSchemaSql } from "./schema/keyword-schema.js";

it("filters competitor ASINs within an organization while preserving tied marketplace order", () => {
  const db = new DatabaseSync(":memory:");
  const asin = "B0MARKET01";
  try {
    db.exec("CREATE TABLE organizations (id INTEGER PRIMARY KEY)");
    const addOrg = db.prepare("INSERT INTO organizations (id) VALUES (?)");
    addOrg.run(1);
    addOrg.run(2);
    db.exec(keywordSchemaSql);
    const add = db.prepare(`INSERT INTO amazon_competitor_pool
      (org_id, asin, marketplace, title, first_seen_date, latest_category_rank, latest_bsr_rank, latest_rank, status)
      VALUES (?, ?, ?, 'Ice Maker', ?, ?, ?, ?, ?)`);
    add.run(1, asin, "amazon.de", "2026-11-29", 14, null, 14, 1);
    add.run(1, asin, "amazon.com", "2026-11-15", 14, 8, 14, 1);
    add.run(1, asin, "amazon.co.uk", "2026-11-30", null, 14, 12, 1);
    add.run(1, asin, "amazon.ca", "2026-11-30", 14, null, null, 0);
    add.run(2, asin, "amazon.com", "2026-11-20", 14, null, 14, 1);
    for (let i = 0; i < 200; i += 1) {
      add.run(1, `FILLER${i}`, "amazon.com", "2026-11-15", i, null, null, 1);
    }

    const store = createCompetitorStore(db);
    for (const analyze of [false, true]) {
      if (analyze) db.exec("ANALYZE");
      const expected = store.listCompetitors({ orgId: 1 }).filter((item) => item.asin === asin);
      expect(expected).toHaveLength(3);
      expect(store.listCompetitors({ orgId: 1, asins: [asin, "B0MISSING1", asin] })).toEqual(expected);
    }
    expect(store.listCompetitors({ orgId: 1, asins: ["B0MISSING1"] })).toEqual([]);
    expect(store.listCompetitors({ orgId: 1, asins: [] })).toEqual([]);
  } finally {
    db.close();
  }
});
