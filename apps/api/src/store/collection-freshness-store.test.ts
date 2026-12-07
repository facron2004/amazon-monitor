import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";

let db: DatabaseSync;
let store: ReturnType<typeof createStore>;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  initSchema(db);
  store = createStore(db);
});

afterEach(() => db.close());

describe("collection freshness configured scope", () => {
  it("marks all sources unconfigured in an empty organization", () => {
    const rows = store.getCollectionFreshness(1);
    expect(rows.map((row) => [row.taskType, row.configured])).toEqual([
      ["category", false],
      ["keyword", false],
      ["review_voc", false]
    ]);
  });

  it("only enables sources with actual monitoring targets", () => {
    store.createKeyword({ orgId: 1, keyword: "ice maker", marketplace: "amazon.com", crawlPages: 1 });
    store.createCategoryMonitor({
      orgId: 1,
      name: "Ice Makers",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/ice-makers",
      crawlTopN: 100
    });
    store.createProduct({ orgId: 1, marketplace: "amazon.com", sku: "SKU-1", asin: "B0TEST0001", title: "Product" });

    const rows = store.getCollectionFreshness(1);
    expect(Object.fromEntries(rows.map((row) => [row.taskType, row.configured]))).toEqual({
      category: true,
      keyword: true,
      review_voc: true
    });
  });
});
