import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { ensureBrandMatrixQualityColumns } from "./brand-matrix-quality-migration.js";
import { createStore, initSchema } from "../store.js";

describe("brand matrix price/quality persistence", () => {
  it("round-trips avgPrice/avgRating/avgReviewCount through replaceBrandMatrix", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const category = store.createCategoryMonitor({
      name: "Ice Makers",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/home-garden/9",
      crawlTopN: 100
    });

    store.replaceBrandMatrix(category.id, "2026-12-03", [
      {
        categoryId: category.id,
        categoryName: category.name,
        marketplace: category.marketplace,
        snapshotDate: "2026-12-03",
        brand: "Acme",
        productCountTop100: 5,
        productCountTop50: 4,
        productCountTop20: 3,
        bestRank: 1,
        averageRank: 2,
        newEntryCount: 0,
        droppedCount: 0,
        rankUpCount: 0,
        rankDownCount: 0,
        priceDownCount: 0,
        couponCount: 0,
        dealCount: 0,
        badgeCount: 0,
        boughtInPastMonthTotal: 0,
        fiveStarShareAvg: null,
        avgPrice: 110.5,
        avgRating: 4.55,
        avgReviewCount: 750,
        topAsins: []
      }
    ] as never);

    const rows = store.listBrandMatrix({ orgId: 1, categoryId: category.id, date: "2026-12-03" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ avgPrice: 110.5, avgRating: 4.55, avgReviewCount: 750 });

    const replacements = Array.from({ length: 21 }, (_, index) => ({ ...rows[0], brand: `Brand ${index}` }));
    expect(() => store.replaceBrandMatrix(category.id, "2026-12-03", [
      ...replacements, replacements[0]
    ])).toThrow(/unique/i);
    expect(store.listBrandMatrix({ orgId: 1, categoryId: category.id, date: "2026-12-03" })).toEqual(rows);
    db.close();
  });

  it("upgrades a legacy table by adding the quality columns once", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE amazon_brand_matrix_snapshot (id INTEGER PRIMARY KEY, brand TEXT)");
    ensureBrandMatrixQualityColumns(db);
    ensureBrandMatrixQualityColumns(db);
    const columns = (db.prepare("PRAGMA table_info(amazon_brand_matrix_snapshot)").all() as Array<{ name: string }>).map(
      (row) => row.name
    );
    expect(columns).toEqual(expect.arrayContaining(["avg_price", "avg_rating", "avg_review_count"]));
    db.close();
  });
});
