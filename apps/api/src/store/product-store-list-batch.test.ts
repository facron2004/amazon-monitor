import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";
import type { Store } from "./types.js";
import type { StoreDatabase, StoreStatement } from "./store-database.js";

/** 计数门面：记录 Store 侧 prepare 了多少条语句（= PG 往返次数的下界）。 */
function countingDatabase(inner: DatabaseSync, onPrepare: () => void): StoreDatabase {
  return {
    prepare(sql: string) {
      onPrepare();
      return inner.prepare(sql) as unknown as StoreStatement;
    },
    exec(sql: string) {
      inner.exec(sql);
    },
    close() {
      inner.close();
    }
  };
}

/**
 * `listProducts` 的批量读取与逐行读取必须逐字段等价。
 *
 * 旧实现：每个产品各跑 `metricRows`（manual 指标 + SP-API 指标 + override 审计）、
 * `eventPressure`、`getSpApiProductEvidence`（sales + inventory），默认 200 行页面
 * 在 PostgreSQL 上是 1000+ 次 worker 往返。新实现一次取整页。
 *
 * 等价性用两条路径对比证明：
 *  1. 批量 `listProducts()` 的每一项 vs 单产品 `getProductDetail()`（后者仍走逐行
 *     查询路径，两者共享 `resolveEffectiveProductMetrics` 与打分函数）；
 *  2. 整页批量 vs 用 `q` 过滤出来的单行批量（批量大小不应改变结果）。
 * 另外对关键字段做绝对值断言，避免「两边一起错」。
 */
describe("listProducts batch reads", () => {
  let db: DatabaseSync;
  let store: Store;
  let dataSourceId: number;
  let syncRunId: number;
  let commerceStoreId: number;

  const productIds = new Map<string, number>();
  let statementCount = 0;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    statementCount = 0;
    store = createStore(countingDatabase(db, () => {
      statementCount += 1;
    }));
    const dataSource = store.createDataSource({ orgId: 1, name: "Batch fixture", sourceType: "amazon_sp_api" });
    dataSourceId = dataSource.id;
    const syncRun = store.createDataSourceSyncRun({
      orgId: 1,
      dataSourceId,
      operation: "sp_api_sales_traffic_daily_sync",
      domain: "sales_traffic",
      mode: "incremental",
      marketplaces: ["US"],
    });
    syncRunId = syncRun.id;
    commerceStoreId = store.createCommerceStore({
      orgId: 1,
      name: "US store",
      marketplace: "amazon.com",
      sellerId: "A1SELLER",
    }).id;
  });

  afterEach(() => {
    db.close();
  });

  it("selects review collection targets in one query with the existing scope, order and cap", () => {
    db.prepare("INSERT INTO organizations(id, name) VALUES (?, ?)").run(2, "Second organization");
    db.prepare(`WITH RECURSIVE products(i) AS (
      SELECT 1 UNION ALL SELECT i + 1 FROM products WHERE i < 1001
    )
    INSERT INTO own_products(org_id, marketplace, sku, asin, title, status, updated_at)
    SELECT 1, 'amazon.com', 'SKU-' || i, CASE WHEN i = 1000 THEN ? ELSE 'ASIN-' || i END,
      'Product ' || i, 'active', '2026-12-07T00:00:00Z' FROM products`).run("\t \u00a0");
    const foreign = store.createProduct({ orgId: 2, marketplace: "amazon.de", sku: "FOREIGN", asin: "ASIN-FOREIGN", title: "Other product" });
    store.createProduct({ orgId: 1, marketplace: "amazon.com", sku: "PAUSED", asin: "ASIN-PAUSED", title: "Paused", status: "paused" });

    for (const orgId of [1, 2, undefined]) {
      const expected = store.listProducts({ orgId, status: "active", limit: 1000 })
        .filter(({ asin }) => asin.trim().length > 0)
        .map(({ id, orgId, marketplace }) => ({ id, orgId, marketplace }));
      statementCount = 0;
      const targets = store.listReviewCollectionTargets(orgId);
      expect(statementCount).toBe(1);
      expect(targets).toEqual(expected);
      if (orgId === 1) expect(targets).toHaveLength(999);
      if (orgId === 2) expect(targets).toEqual([{ id: foreign.id, orgId: 2, marketplace: "amazon.de" }]);
    }
  });

  function insertProduct(sku: string, asin: string, marketplace: string, metrics: Array<{ date: string; salesAmount: number }>) {
    const product = store.createProduct({ orgId: 1, marketplace, sku, asin, title: `${sku} title` });
    productIds.set(sku, product.id);
    for (const metric of metrics) {
      store.upsertProductDailyMetric({ productId: product.id, date: metric.date, salesAmount: metric.salesAmount, orders: 1 });
    }
    return product;
  }

  function insertSalesFact(input: { productId: number; businessDate: string; salesAmount: number; sellerSku: string }) {
    db.prepare(
      `INSERT INTO sp_api_sales_traffic_daily
         (org_id, data_source_id, sync_run_id, commerce_store_id, marketplace, business_date, seller_sku,
          product_id, asin, scope, sessions, orders, sales_amount, currency, synced_at, status)
       VALUES (1, ?, ?, ?, 'amazon.com', ?, ?, ?, ?, 'sku_daily', 10, 2, ?, 'USD', ?, 'success')`,
    ).run(
      dataSourceId, syncRunId, commerceStoreId, input.businessDate, input.sellerSku,
      input.productId, `ASIN-${input.productId}`, input.salesAmount,
      `${input.businessDate}T00:00:00.000Z`,
    );
  }

  function seedFixture() {
    // P1: 35 天指标（超过列表 30 天窗口）+ SP-API 事实 + override
    const metrics = Array.from({ length: 35 }, (_, index) => {
      const day = new Date(Date.UTC(2026, 6, 1 + index)).toISOString().slice(0, 10);
      return { date: day, salesAmount: 100 + index };
    });
    const p1 = insertProduct("SKU-A", "B0AAAA1111", "amazon.com", metrics);
    insertSalesFact({ productId: p1.id, businessDate: "2026-08-02", salesAmount: 250, sellerSku: "SKU-A" });
    insertSalesFact({ productId: p1.id, businessDate: "2026-08-03", salesAmount: 300, sellerSku: "SKU-A" });
    db.prepare(
      `INSERT INTO data_source_override_audits
         (org_id, data_source_id, sync_run_id, product_id, domain, effective_date, field_name,
          previous_data_source_id, previous_sync_run_id, previous_value, new_value, overridden_by_id,
          reason, restore_on_sp_api_success, created_at)
       VALUES (1, ?, ?, ?, 'sales_traffic', '2026-08-03', 'salesAmount', ?, ?, 300, 777, 1, 'manual fix', 0, ?)`,
    ).run(dataSourceId, syncRunId, p1.id, dataSourceId, syncRunId, "2026-08-03T01:00:00.000Z");
    db.prepare(
      `INSERT INTO sp_api_inventory_latest
         (org_id, data_source_id, sync_run_id, commerce_store_id, marketplace, seller_sku, product_id, asin,
          fulfillable_quantity, total_quantity, source_time, synced_at, status)
       VALUES (1, ?, ?, ?, 'amazon.com', 'SKU-A', ?, 'B0AAAA1111', 12, 20, '2026-08-04T00:00:00.000Z', '2026-08-04T00:00:00.000Z', 'success')`,
    ).run(dataSourceId, syncRunId, commerceStoreId, p1.id);

    // P2: 只有 5 天指标，另一站点
    insertProduct("SKU-B", "B0BBBB2222", "amazon.de", [
      { date: "2026-07-30", salesAmount: 40 },
      { date: "2026-07-31", salesAmount: 42 },
      { date: "2026-08-01", salesAmount: 44 },
      { date: "2026-08-02", salesAmount: 46 },
      { date: "2026-08-03", salesAmount: 48 },
    ]);

    // P3: 与 P1 同 ASIN、另一个站点、无指标
    insertProduct("SKU-C", "B0AAAA1111", "amazon.co.uk", []);

    // 事件压力：窗口内 P0×1 + P1×1，窗口外（2026-06-01）的 P0 不得计入
    for (const event of [
      { id: "batch-evt-p0", date: "2026-08-01", level: "P0" },
      { id: "batch-evt-p1", date: "2026-07-30", level: "P1" },
      { id: "batch-evt-old-p0", date: "2026-06-01", level: "P0" },
    ]) {
      store.upsertInsightEvent({
        id: event.id,
        eventDate: event.date,
        asin: "B0AAAA1111",
        brand: "BrandX",
        categoryId: null,
        keywordId: null,
        eventType: "PRICE_DROP",
        eventLevel: event.level,
        eventTitle: "降价",
        eventSummary: "对手降价",
        attributionTags: ["PRICE_DRIVEN"],
        evidence: { marketplace: "US", evidenceItems: [] },
        scoreTotal: 60,
        scoreLevel: "B",
        scoreBreakdown: { rankingScore: 0, productScore: 0, promoScore: 0, brandScore: 0, riskScore: 0, reasons: [] },
        suggestedAction: "关注",
        status: "TODO",
        reviewDueDate: null,
        reviewResult: null,
        userNote: null,
      } as unknown as Parameters<Store["upsertInsightEvent"]>[0]);
    }
  }

  it("keeps the statement count flat instead of growing with the row count", () => {
    seedFixture();

    const beforePage = statementCount;
    const items = store.listProducts({ orgId: 1 });
    const pageStatements = statementCount - beforePage;
    expect(items).toHaveLength(3);

    const beforeSingle = statementCount;
    store.listProducts({ orgId: 1, q: "SKU-B" });
    const singleStatements = statementCount - beforeSingle;

    // 3 行页面相对 1 行页面只多一条 override 审计查询（SKU-A 当天 manual 与 SP-API
    // 同时存在），而不是每行 5–6 条；整页固定 ≤ 8 条。
    expect(pageStatements).toBeLessThanOrEqual(singleStatements + 2);
    expect(pageStatements).toBeLessThanOrEqual(8);
  });

  it("matches the per-row read path field by field", () => {
    seedFixture();
    const items = store.listProducts({ orgId: 1 });
    expect(items.map((item) => item.sku).sort()).toEqual(["SKU-A", "SKU-B", "SKU-C"]);

    for (const item of items) {
      const detail = store.getProductDetail(item.id);
      expect(detail).not.toBeNull();
      expect(item.latestMetric).toEqual(detail!.latestMetric);
      expect(item.riskScore).toEqual(detail!.riskScore);
      expect(item.opportunityScore).toEqual(detail!.opportunityScore);
      expect(item.spApiEvidence).toEqual(detail!.spApiEvidence);
    }
  });

  it("produces the same item for a one-row page as for the full page", () => {
    seedFixture();
    const items = store.listProducts({ orgId: 1 });
    for (const item of items) {
      const single = store.listProducts({ orgId: 1, q: item.sku });
      expect(single).toHaveLength(1);
      expect(single[0]).toEqual(item);
    }
  });

  it("keeps the 30-day window, the SP-API merge and the event-pressure window", () => {
    seedFixture();
    const items = store.listProducts({ orgId: 1 });
    const byS = new Map(items.map((item) => [item.sku, item]));
    const pressureReason = (item: (typeof items)[number]) =>
      item.riskScore.dimensions.find((dimension) => dimension.key === "competitor_pressure")!.reason;

    const a = byS.get("SKU-A")!;
    expect(a.latestMetric).toMatchObject({ date: "2026-08-04" });
    // SP-API 证据独立于聚合指标行
    expect(a.spApiEvidence.sales).toMatchObject({ salesAmount: 300, businessDate: "2026-08-03" });
    expect(a.spApiEvidence.inventory).toMatchObject({ fulfillableQuantity: 12, totalQuantity: 20 });
    // 近 14 天窗口：P0 只有 1 条（2026-06-01 那条在窗口外）
    expect(pressureReason(a)).toBe("近 14 天关联事件 P0 1 / P1 1 / P2 0");

    const b = byS.get("SKU-B")!;
    expect(b.latestMetric).toMatchObject({ date: "2026-08-03", salesAmount: 48 });
    expect(b.spApiEvidence).toEqual({ sales: null, inventory: null });
    // 事件按 asin 归属：B0BBBB2222 没有事件，所以压力为 0
    expect(pressureReason(b)).toBe("近 14 天暂无关联高优先级事件");

    const c = byS.get("SKU-C")!;
    expect(c.latestMetric).toBeNull();
    expect(c.riskScore.date).toBeNull();
    // 与 SKU-A 同 ASIN，但时间窗（今天 - 14 天）内没有事件，说明压力按 asin+窗口日期
    // 分开取，不是整页共用一个窗口
    expect(pressureReason(c)).toBe("近 14 天暂无关联高优先级事件");
  });

  it("applies the same override merge as the single-row path", () => {
    seedFixture();
    const detailProductId = productIds.get("SKU-A")!;

    // 2026-08-02 只有 manual(101) + SP-API(250)，没有 override → 生效值取 SP-API
    const merged = store.listProducts({ orgId: 1, date: "2026-08-02" }).find((item) => item.sku === "SKU-A")!;
    expect(merged.latestMetric).toMatchObject({ date: "2026-08-02", salesAmount: 250 });

    // 2026-08-03 存在 restore_on_sp_api_success = 0 的 override（钉住 manual 值 133）
    const pinned = store.listProducts({ orgId: 1, date: "2026-08-03" }).find((item) => item.sku === "SKU-A")!;
    const detail = store.getProductDetail(detailProductId, "2026-08-03")!;
    expect(pinned.latestMetric).toMatchObject({ date: "2026-08-03", salesAmount: 133 });
    expect(pinned.latestMetric).toEqual(detail.latestMetric);
    expect(pinned.riskScore).toEqual(detail.riskScore);
    expect(pinned.opportunityScore).toEqual(detail.opportunityScore);
  });
});
