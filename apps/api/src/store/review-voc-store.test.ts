import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";

describe("review VOC sync state store", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    store = createStore(db);
  });

  function seedProduct(asin = "B0SYNCSTATE") {
    return store.createProduct({
      orgId: 1,
      marketplace: "amazon.com",
      sku: "SKU-SYNC",
      asin,
      title: "Sync state product",
      status: "active"
    });
  }

  it("returns null when the product has no sync state", () => {
    const product = seedProduct();
    expect(store.getProductReviewSyncState(product.id)).toBeNull();
  });

  it("round-trips a sync state with patch semantics", () => {
    const product = seedProduct();
    store.upsertProductReviewSyncState({
      productId: product.id,
      lastAttemptAt: "2026-05-16T08:00:00.000Z",
      lastSuccessAt: "2026-05-16T08:00:00.000Z",
      reviewCount: 12,
      syncStatus: "success"
    });

    const state = store.getProductReviewSyncState(product.id);
    expect(state).toMatchObject({
      productId: product.id,
      syncStatus: "success",
      reviewCount: 12,
      blockedCount: 0,
      blockedUntil: null
    });

    // Undefined fields keep the stored values; explicit fields replace them.
    store.upsertProductReviewSyncState({
      productId: product.id,
      syncStatus: "failed",
      syncError: "Amazon blocked review collection",
      blockedCount: 1,
      blockedUntil: "2026-05-16T09:00:00.000Z"
    });
    const patched = store.getProductReviewSyncState(product.id);
    expect(patched).toMatchObject({
      syncStatus: "failed",
      syncError: "Amazon blocked review collection",
      blockedCount: 1,
      blockedUntil: "2026-05-16T09:00:00.000Z",
      // kept from the previous write:
      lastSuccessAt: "2026-05-16T08:00:00.000Z",
      reviewCount: 12
    });
  });

  it("scopes reads by organization", () => {
    const product = seedProduct();
    store.upsertProductReviewSyncState({ productId: product.id, syncStatus: "success" });

    expect(store.getProductReviewSyncState(product.id, product.orgId)?.syncStatus).toBe("success");
    expect(store.getProductReviewSyncState(product.id, product.orgId + 999)).toBeNull();
  });

  it("rejects sync-state writes for unknown products", () => {
    expect(() => store.upsertProductReviewSyncState({ productId: 987654, syncStatus: "failed" })).toThrow();
  });
});
