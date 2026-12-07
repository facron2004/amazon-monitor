import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, initSchema } from "../store.js";
import type { Store } from "../store/types.js";
import { promoteInventoryFixture, promoteSalesTrafficFixture } from "./sp-api-fixture-sync.js";

const fixtureDirectory = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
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

describe("SP-API fixture promotion", () => {
  it("promotes store and mapped ASIN sales facts", () => {
    const context = createContext("sp_api_sales_traffic_daily_sync", "sales_traffic");
    store.createProduct({
      orgId: 1,
      storeId: context.commerceStoreId,
      marketplace: "US",
      sku: "FIXTURE-SKU-1",
      asin: "B0FIXTURE01",
      title: "Fixture product"
    });

    const result = promoteSalesTrafficFixture(store, {
      ...context,
      marketplace: "US",
      document: readFixture("sp-api-sales-traffic.single-day.json"),
      documentId: "sales-report-1"
    });

    expect(result).toEqual({ totalRows: 2, importedRows: 2, createdRecords: 2, updatedRecords: 0, unmappedRows: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM sp_api_sales_traffic_daily").get()).toEqual({ count: 2 });
    expect(store.countOpenDataSourceMappingIssues(context.dataSourceId, 1)).toBe(0);
  });

  it("keeps store sales when an ASIN cannot be mapped and records a data-quality issue", () => {
    const context = createContext("sp_api_sales_traffic_daily_sync", "sales_traffic");
    const document = readFixture("sp-api-sales-traffic.single-day.json") as {
      salesAndTrafficByAsin: Array<{ childAsin: string }>;
    };
    document.salesAndTrafficByAsin[0].childAsin = "B0UNKNOWN01";

    const result = promoteSalesTrafficFixture(store, {
      ...context,
      marketplace: "US",
      document,
      documentId: "sales-report-unmapped"
    });

    expect(result).toEqual({ totalRows: 2, importedRows: 1, createdRecords: 1, updatedRecords: 0, unmappedRows: 1 });
    expect(store.listDataSourceMappingIssues({ orgId: 1, dataSourceId: context.dataSourceId })).toEqual([
      expect.objectContaining({ issueType: "unknown_asin", sourceAsin: "B0UNKNOWN01", status: "open" })
    ]);
  });

  it("finds ambiguous sales mappings without loading per-product metrics", () => {
    const context = createContext("sp_api_sales_traffic_daily_sync", "sales_traffic");
    const candidates = ["FIRST", "SECOND"].map((sku) => store.createProduct({
      orgId: 1, storeId: context.commerceStoreId, marketplace: "US", sku, asin: "B0FIXTURE01", title: sku
    }));
    const listProducts = vi.spyOn(store, "listProducts");

    const result = promoteSalesTrafficFixture(store, {
      ...context, marketplace: "US", document: readFixture("sp-api-sales-traffic.single-day.json"), documentId: "sales-ambiguous"
    });

    expect(listProducts).not.toHaveBeenCalled();
    expect(result).toMatchObject({ importedRows: 1, unmappedRows: 1 });
    expect(store.listDataSourceMappingIssues({ orgId: 1, dataSourceId: context.dataSourceId })).toEqual([
      expect.objectContaining({ issueType: "ambiguous_asin", candidateProductIds: candidates.map((product) => product.id) })
    ]);
  });

  it("promotes inventory raw evidence while flagging an unknown seller SKU", () => {
    const context = createContext("sp_api_fba_inventory_incremental_sync", "fba_inventory");

    const result = promoteInventoryFixture(store, {
      ...context,
      marketplace: "US",
      document: readFixture("sp-api-inventory.page.json"),
      documentId: "inventory-page-1"
    });

    expect(result).toEqual({ totalRows: 1, importedRows: 1, createdRecords: 1, updatedRecords: 0, unmappedRows: 1 });
    expect(db.prepare(
      "SELECT product_id, inbound_quantity FROM sp_api_inventory_latest WHERE seller_sku = 'FIXTURE-SKU-1'"
    ).get()).toEqual({ product_id: null, inbound_quantity: 12 });
    expect(store.listDataSourceMappingIssues({ orgId: 1, dataSourceId: context.dataSourceId })).toEqual([
      expect.objectContaining({ issueType: "unknown_sku", sellerSku: "FIXTURE-SKU-1" })
    ]);
  });

  it("keeps cross-store and ASIN diagnostics distinct and preserves resolved issues on replay", () => {
    const context = createContext("sp_api_fba_inventory_incremental_sync", "fba_inventory");
    const otherStore = store.createCommerceStore({ orgId: 1, name: "Other store", marketplace: "amazon.com", sellerId: "OTHER" });
    const otherOrg = store.createOrganization({ name: "Other inventory organization" });
    const crossStore = store.createProduct({ orgId: 1, storeId: otherStore.id, marketplace: "US", sku: "CROSS", asin: "B0CROSS001", title: "Other store" });
    const conflict = store.createProduct({ orgId: 1, storeId: context.commerceStoreId, marketplace: "US", sku: "CONFLICT", asin: "B0OWN00001", title: "Conflict" });
    store.createProduct({ orgId: otherOrg.id, marketplace: "US", sku: "MISSING", asin: "B0OWN00002", title: "Other organization" });
    const getBySku = vi.spyOn(store, "getProductBySku");
    const input = {
      ...context, marketplace: "US", documentId: "inventory-diagnostics",
      document: { inventorySummaries: [
        { sellerSku: "CROSS", asin: "B0CROSS001" }, { sellerSku: "CONFLICT", asin: "B0DIFF0001" },
        { sellerSku: "MISSING", asin: "B0OWN00002" }, { sellerSku: " CROSS ", asin: "B0CROSS001" }
      ] }
    };

    expect(promoteInventoryFixture(store, input)).toMatchObject({ importedRows: 4, unmappedRows: 4 });
    expect(getBySku).not.toHaveBeenCalled();
    const listIssues = () => store.listDataSourceMappingIssues({ orgId: 1, dataSourceId: context.dataSourceId });
    expect(listIssues()).toEqual(expect.arrayContaining([
      expect.objectContaining({ sellerSku: "CROSS", issueType: "unknown_sku", candidateProductIds: [crossStore.id], occurrenceCount: 2 }),
      expect.objectContaining({ sellerSku: "CONFLICT", issueType: "asin_conflict", candidateProductIds: [conflict.id] }),
      expect.objectContaining({ sellerSku: "MISSING", issueType: "unknown_sku", candidateProductIds: [] })
    ]));
    const issue = listIssues().find((item) => item.sellerSku === "CROSS")!;
    store.updateDataSourceMappingIssue(issue.id, 1, context.dataSourceId, { status: "resolved", resolutionNote: "Reviewed" });
    promoteInventoryFixture(store, input);
    expect(listIssues().find((item) => item.id === issue.id)).toMatchObject({ status: "resolved", resolutionNote: "Reviewed", occurrenceCount: 4 });
  });

  it("rolls back mapping diagnostics if the lease is lost after a batch is written", () => {
    const context = createContext("sp_api_fba_inventory_incremental_sync", "fba_inventory");
    const count = db.prepare("SELECT COUNT(*) AS count FROM data_source_mapping_issues");
    expect(() => promoteInventoryFixture(store, {
      ...context, marketplace: "US", documentId: "inventory-abort",
      document: { inventorySummaries: Array.from({ length: 25 }, (_, index) => ({ sellerSku: `UNKNOWN-${index}` })) },
      ensureActive: () => { if (Number(count.get()?.count) > 0) throw new DOMException("lost lease", "AbortError"); }
    })).toThrow("lost lease");
    expect(count.get()).toEqual({ count: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM sp_api_inventory_latest").get()).toEqual({ count: 0 });
  });
});

function createContext(
  operation: "sp_api_sales_traffic_daily_sync" | "sp_api_fba_inventory_incremental_sync",
  domain: "sales_traffic" | "fba_inventory"
) {
  const source = store.createDataSource({
    orgId: 1,
    name: `Fixture ${operation} ${Date.now()}`,
    sourceType: "amazon_sp_api"
  });
  const commerceStore = store.createCommerceStore({
    orgId: 1,
    name: `Fixture store ${Date.now()}`,
    marketplace: "amazon.com",
    sellerId: "FIXTURE-SELLER"
  });
  const run = store.createDataSourceSyncRun({
    orgId: 1,
    dataSourceId: source.id,
    operation,
    domain,
    credentialVersion: 1,
    idempotencyKey: `${operation}-${Date.now()}`
  });
  return {
    orgId: 1,
    dataSourceId: source.id,
    syncRunId: run.id,
    commerceStoreId: commerceStore.id
  };
}

function readFixture(fileName: string): unknown {
  return JSON.parse(readFileSync(join(fixtureDirectory, fileName), "utf8")) as unknown;
}
