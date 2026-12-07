import { DatabaseSync } from "node:sqlite";
import type { BestsellerRankSnapshot } from "@amazon-monitor/shared";
import { expect, it, vi } from "vitest";
import { createCategoryPriceStore } from "./category-price-store.js";
import { createCategorySnapshotStore } from "./category-snapshot-store.js";
import { categorySchemaSql } from "./schema/category-schema.js";
import { monitorSchemaSql } from "./schema/monitor-schema.js";

it("writes price lows for the batch by category, marketplace, and inclusive date window", () => {
  const db = new DatabaseSync(":memory:");
  const date = "2026-11-30";
  const asin = "B0PRICES01";
  try {
    db.exec(monitorSchemaSql);
    db.exec(categorySchemaSql);
    db.prepare(`INSERT INTO amazon_bestseller_category_monitor (id, name, marketplace, category_url)
      VALUES (?, 'Ice Makers', 'amazon.com', 'https://www.amazon.com/Best-Sellers/zgbs')`).run(1);
    const insert = db.prepare(`INSERT INTO amazon_bestseller_rank_snapshot
      (category_id, marketplace, asin, snapshot_date, current_price, category_name, rank_no, title)
      VALUES (?, ?, ?, ?, ?, 'Ice Makers', 1, 'Ice Maker')`);
    insert.run(1, "amazon.com", asin, date, 140);
    insert.run(1, "amazon.com", asin, "2026-11-01", 100);
    insert.run(1, "amazon.com", asin, "2026-10-31", 95);
    insert.run(1, "amazon.com", asin, "2026-10-02", 90);
    insert.run(1, "amazon.com", asin, "2026-10-01", 85);
    insert.run(1, "amazon.com", asin, "2026-09-02", 80);
    insert.run(1, "amazon.com", asin, "2026-09-01", 75);
    insert.run(1, "amazon.com", asin, "2026-12-01", 1);
    insert.run(2, "amazon.com", asin, date, 2);
    insert.run(1, "amazon.co.uk", asin, date, 35);
    insert.run(1, "amazon.com", "B0OUTSCOPE", date, 3);
    insert.run(1, "amazon.com", "B0MISS0001", date, null);
    insert.run(1, "amazon.com", "B0OLDONLY1", "2026-09-01", 110);
    for (const price of Array.from({ length: 10 }, (_, index) => index + 1)) {
      insert.run(1, "amazon.com", "B0FUTURE01", "2026-12-01", price);
      insert.run(1, "amazon.com", "B0FUTURE02", "2026-12-01", price);
      insert.run(1, "amazon.com", "B0FUTURE03", "2026-12-01", price);
    }
    insert.run(1, "amazon.com", "B0FUTURE01", "2026-09-02", 60);
    insert.run(1, "amazon.com", "B0FUTURE01", "2026-09-01", 80);
    insert.run(1, "amazon.com", "B0FUTURE02", "2026-09-01", 50);

    const store = createCategoryPriceStore(db, createCategorySnapshotStore(db));
    const us: BestsellerRankSnapshot = {
      categoryId: 1,
      categoryName: "Ice Makers",
      marketplace: "amazon.com",
      snapshotDate: date,
      asin,
      rank: 1,
      title: "Ice Maker",
      brand: null,
      imageUrl: "",
      productUrl: "",
      currentPrice: 140,
      currency: "$",
      couponText: null,
      couponValue: null,
      couponRate: null,
      finalEstimatedPrice: 140,
      rating: null,
      reviewCount: null,
      isPrime: false,
      dealBadge: null,
      bsrRank: 1,
      bsrCategory: "Ice Makers"
    };
    const prepare = db.prepare.bind(db);
    const writes = vi.fn();
    const prepareSpy = vi.spyOn(db, "prepare").mockImplementation((sql) => {
      const statement = prepare(sql);
      if (sql.includes("INSERT INTO amazon_product_price_history")) {
        const run = statement.run.bind(statement);
        vi.spyOn(statement, "run").mockImplementation((...params) => {
          writes();
          return run(...params);
        });
      }
      return statement;
    });
    store.replaceProductPriceHistoryForDate(1, date, [
      { ...us, currentPrice: 141 },
      { ...us, marketplace: "amazon.co.uk", currentPrice: 35 },
      us,
      { ...us, asin: "B0MISS0001", currentPrice: null },
      { ...us, asin: "B0OLDONLY1", currentPrice: null },
      { ...us, asin: "B0FUTURE01", currentPrice: null },
      { ...us, asin: "B0FUTURE02", currentPrice: null },
      { ...us, asin: "B0FUTURE03", currentPrice: null }
    ]);
    prepareSpy.mockRestore();
    expect(writes).toHaveBeenCalledTimes(2);

    const prices = store.listProductPriceHistory({ categoryId: 1, date });
    expect(prices).toHaveLength(7);
    expect(prices).toEqual(expect.arrayContaining([
      expect.objectContaining({
        asin, marketplace: "amazon.com", currentPrice: 140,
        t30LowPrice: 100, t60LowPrice: 90, t90LowPrice: 80, monitoringLowPrice: 75
      }),
      expect.objectContaining({
        asin, marketplace: "amazon.co.uk", currentPrice: 35,
        t30LowPrice: 35, t60LowPrice: 35, t90LowPrice: 35, monitoringLowPrice: 35
      }),
      expect.objectContaining({
        asin: "B0MISS0001", t30LowPrice: null, t60LowPrice: null, t90LowPrice: null, monitoringLowPrice: null
      }),
      expect.objectContaining({
        asin: "B0OLDONLY1", t30LowPrice: null, t60LowPrice: null, t90LowPrice: null, monitoringLowPrice: 110
      }),
      expect.objectContaining({
        asin: "B0FUTURE01", t90LowPrice: 60, monitoringLowPrice: 60
      }),
      expect.objectContaining({
        asin: "B0FUTURE02", t90LowPrice: null, monitoringLowPrice: 50
      }),
      expect.objectContaining({
        asin: "B0FUTURE03", t90LowPrice: null, monitoringLowPrice: null
      })
    ]));
    expect(store.getCategoryReviewPrices(1, date, 1)).toEqual(new Map([
      [asin, 35], ["B0MISS0001", null], ["B0OLDONLY1", null], ["B0FUTURE01", null], ["B0FUTURE02", null], ["B0FUTURE03", null]
    ]));
    expect(store.getCategoryReviewPrices(1, date, 2).size).toBe(0);
    expect(store.getCategoryReviewPrices(1, "2026-11-01", 1).size).toBe(0);

    db.exec(`CREATE TRIGGER reject_price_fixture BEFORE INSERT ON amazon_product_price_history
      WHEN NEW.asin = 'B0REJECTED' BEGIN SELECT RAISE(ABORT, 'Invalid price fixture'); END;`);
    const replacements = Array.from({ length: 102 }, (_, index) => ({
      ...us, asin: index === 101 ? "B0REJECTED" : `B0BATCH${String(index).padStart(3, "0")}`
    }));
    expect(() => store.replaceProductPriceHistoryForDate(1, date, replacements, [])).toThrow("Invalid price fixture");
    expect(store.listProductPriceHistory({ categoryId: 1, date })).toEqual(prices);

    // Equal 30-day lows keep the first history row, as the per-ASIN read did.
    db.prepare("UPDATE amazon_product_price_history SET t30_low_price = ? WHERE asin = ?").run(30, asin);
    const previousChoice = store.listProductPriceHistory({ categoryId: 1, date, asin, limit: 1 })[0];
    expect(previousChoice.currentPrice).toBe(140);
    expect(store.getCategoryReviewPrices(1, date, 1).get(asin)).toBe(previousChoice.currentPrice);

    store.replaceProductPriceHistoryForDate(1, date, []);
    expect(store.listProductPriceHistory({ categoryId: 1, date })).toEqual([]);
  } finally {
    db.close();
  }
});
