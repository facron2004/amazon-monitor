import { DatabaseSync } from "node:sqlite";
import { decorateBestsellerSnapshots } from "@amazon-monitor/shared";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApiApp } from "../server.js";
import { createStore, initSchema } from "../store.js";

const product = (asin: string, brand: string, rank: number, price: number, rating: number) => ({
  rank,
  asin,
  title: `${brand} ice maker ${asin}`,
  brand,
  imageUrl: `https://example.com/${asin}.jpg`,
  productUrl: `https://www.amazon.com/dp/${asin}`,
  currentPrice: price,
  originalPrice: null,
  couponText: null,
  currency: "$",
  rating,
  reviewCount: 500,
  isPrime: true,
  dealBadge: null
});

describe("category brand quadrant route", () => {
  it("returns quadrant counts, medians and opportunities for the category", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const category = store.createCategoryMonitor({
      name: "Ice Makers",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/home-garden/1",
      crawlTopN: 100
    });
    store.insertCategorySnapshots(
      decorateBestsellerSnapshots({
        categoryId: category.id,
        categoryName: category.name,
        marketplace: category.marketplace,
        snapshotDate: "2026-12-02",
        products: [
          product("B0QUADACME1", "Acme", 1, 100, 4.6),
          product("B0QUADACME2", "Acme", 2, 110, 4.6),
          product("B0QUADACME3", "Acme", 3, 120, 4.6),
          product("B0QUADBUDG1", "Budget", 4, 60, 3.6),
          product("B0QUADBUDG2", "Budget", 5, 65, 3.6),
          product("B0QUADBUDG3", "Budget", 6, 70, 3.6)
        ]
      }) as never
    );

    const response = await api
      .get(`/api/categories/${category.id}/brand-quadrant?date=2026-12-02`)
      .expect(200);
    expect(response.headers["cache-control"]).toContain("max-age=15");
    expect(response.body.categoryId).toBe(category.id);
    expect(response.body.date).toBe("2026-12-02");
    expect(response.body.summary).toMatchObject({
      total: 2,
      priceHighRatingHigh: 1,
      priceLowRatingLow: 1
    });
    expect(response.body.medianPrice).toBeGreaterThan(0);
    expect(response.body.quadrants.highPriceHighRating).toEqual(["Acme"]);
    expect(response.body.quadrants.lowPriceLowRating).toEqual(["Budget"]);
    expect(response.body.pricePercentiles.p50).toBeGreaterThan(0);
    expect(response.body.coverage).toEqual({ collected: 6, target: 100 });
    expect(response.body.opportunities).toEqual([]);

    db.close();
  });

  it("honours minProducts and ratingFloor query overrides", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const category = store.createCategoryMonitor({
      name: "Override Category",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/home-garden/3",
      crawlTopN: 100
    });
    store.insertCategorySnapshots(
      decorateBestsellerSnapshots({
        categoryId: category.id,
        categoryName: category.name,
        marketplace: category.marketplace,
        snapshotDate: "2026-12-02",
        products: [
          product("B0OVRACME01", "Acme", 1, 100, 4.6),
          product("B0OVRACME02", "Acme", 2, 110, 4.6),
          product("B0OVRACME03", "Acme", 3, 120, 4.6),
          product("B0OVRBUDG01", "Budget", 4, 60, 3.6),
          product("B0OVRBUDG02", "Budget", 5, 65, 3.6),
          product("B0OVRBUDG03", "Budget", 6, 70, 3.6),
          product("B0OVRMID001", "Mid", 7, 80, 4.2)
        ]
      }) as never
    );

    const base = await api
      .get(`/api/categories/${category.id}/brand-quadrant?date=2026-12-02`)
      .expect(200);
    expect(base.body.summary.total).toBe(2);
    expect(base.body.opportunities).toEqual([]);

    const overridden = await api
      .get(`/api/categories/${category.id}/brand-quadrant?date=2026-12-02&minProducts=1&ratingFloor=4.0`)
      .expect(200);
    expect(overridden.body.summary.total).toBe(3);
    expect(overridden.body.opportunities.map((item: { brand: string }) => item.brand)).toContain("Mid");

    db.close();
  });

  it("reports zero quadrants when the category has no price/rating evidence", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const category = store.createCategoryMonitor({
      name: "Empty Category",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/home-garden/2",
      crawlTopN: 100
    });
    store.insertCategorySnapshots(
      decorateBestsellerSnapshots({
        categoryId: category.id,
        categoryName: category.name,
        marketplace: category.marketplace,
        snapshotDate: "2026-12-02",
        products: [product("B0SPARSE0001", "Sparse", 1, 0, 0)]
      }) as never
    );

    const response = await api
      .get(`/api/categories/${category.id}/brand-quadrant?date=2026-12-02`)
      .expect(200);
    expect(response.body.summary.total).toBe(0);
    expect(response.body.medianPrice).toBeNull();
    expect(response.body.medianRating).toBeNull();
    expect(response.body.opportunities).toEqual([]);
    expect(response.body.quadrants.highPriceHighRating).toEqual([]);

    db.close();
  });

  it("uses persisted brand-matrix rows when they carry price/quality evidence", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    const category = store.createCategoryMonitor({
      name: "Persisted Category",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/home-garden/4",
      crawlTopN: 100
    });
    const row = (brand: string, price: number, rating: number) => ({
      categoryId: category.id,
      categoryName: category.name,
      marketplace: category.marketplace,
      snapshotDate: "2026-12-03",
      brand,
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
      avgPrice: price,
      avgRating: rating,
      avgReviewCount: 600,
      topAsins: []
    });
    store.replaceBrandMatrix(category.id, "2026-12-03", [
      row("Premium", 300, 4.8),
      row("Value", 60, 4.6)
    ] as never);

    const response = await api
      .get(`/api/categories/${category.id}/brand-quadrant?date=2026-12-03`)
      .expect(200);
    expect(response.body.quadrants.highPriceHighRating).toEqual(["Premium"]);
    expect(response.body.quadrants.lowPriceLowRating).toEqual(["Value"]);
    expect(response.body.summary.total).toBe(2);

    const detail = await api.get(`/api/categories/${category.id}/detail?date=2026-12-03`).expect(200);
    expect(detail.headers["cache-control"]).toContain("max-age=15");
    expect(detail.body.coverage).toEqual({ collected: 0, target: 100 });
    expect(detail.body.pricePercentiles).toEqual({ p25: null, p50: null, p75: null });
    expect(detail.body.brandMatrix[0]).toMatchObject({
      brand: expect.any(String),
      avgPrice: expect.any(Number),
      avgRating: expect.any(Number),
      avgReviewCount: 600
    });

    db.close();
  });

  it("returns 404 for an unknown category", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const api = request.agent(createApiApp(store));
    await api.post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);

    await api.get("/api/categories/99999/brand-quadrant?date=2026-12-02").expect(404);
    db.close();
  });
});
