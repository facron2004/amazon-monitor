#!/usr/bin/env node
/**
 * PostgreSQL route-coverage probe.
 *
 * Boots the real Express API exactly like `scripts/verify-postgres-runtime.mjs`
 * does (unique throwaway schema, ENABLE_CRON=false, RUN_WORKER=false, ephemeral
 * port, temp WEB_DIST_PATH), seeds a representative fixture through the store
 * layer, then calls every safe route over HTTP with an authenticated admin
 * cookie and records status / latency / body size / database-error smells.
 *
 * Usage:
 *   node scripts/verify-postgres-routes.mjs
 *
 * Environment:
 *   DATABASE_URL         PostgreSQL DSN. Defaults to the local verification
 *                        instance: postgresql://amazon_monitor:verify@127.0.0.1:55432/amazon_monitor
 *   DATABASE_SCHEMA      Overridden per run with a random schema name.
 *   PGSCAN_KEEP_SCHEMA   "1" keeps the throwaway schema for post-mortem.
 *   PGSCAN_STRICT        "1" also fails the run on resource-absent (404) routes.
 *   PGSCAN_TIMEOUT_MS    Per-request timeout (default 15000).
 *
 * Exit code: 0 when every exercised route passed, 1 otherwise.
 * Report:    tmp/pgscan/routes-report.json
 *
 * This script only reads the API surface (route table introspected from the live
 * Express app) and writes its own report; it never modifies tracked source.
 */
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  buildBrandMatrixSnapshots,
  decorateBestsellerSnapshots,
  decorateSnapshotRanks,
  isoDate,
  isoDateOffset
} from "@amazon-monitor/shared";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDirectory, "..");
const distModule = (relativePath) =>
  pathToFileURL(join(repoRoot, "apps", "api", "dist", relativePath)).href;
const reportPath = join(repoRoot, "tmp", "pgscan", "routes-report.json");

const today = isoDate();
const yesterday = isoDateOffset(today, -1);
const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

const keepSchema = process.env.PGSCAN_KEEP_SCHEMA === "1";
const strict = process.env.PGSCAN_STRICT === "1";
const requestTimeoutMs = Number(process.env.PGSCAN_TIMEOUT_MS ?? 15_000);
const databaseUrl =
  process.env.DATABASE_URL?.trim() ||
  "postgresql://amazon_monitor:verify@127.0.0.1:55432/amazon_monitor";

const tempDirectory = mkdtempSync(join(tmpdir(), "amazon-monitor-pgscan-routes-"));
const schema = `pgscan_routes_${randomUUID().replaceAll("-", "")}`;
const adminPassword = randomUUID();
const originalCwd = process.cwd();

Object.assign(process.env, {
  DATABASE_URL: databaseUrl,
  DATABASE_SCHEMA: schema,
  ADMIN_INITIAL_PASSWORD: adminPassword,
  HOST: "127.0.0.1",
  PORT: "0",
  ENABLE_CRON: "false",
  RUN_WORKER: "false",
  WEB_DIST_PATH: tempDirectory
});
delete process.env.DESKTOP_PROCESS_ROLE;
writeFileSync(
  join(tempDirectory, "index.html"),
  "<!doctype html><title>PostgreSQL route coverage probe</title>"
);
process.chdir(tempDirectory);

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const fixture = {};
const seedResults = [];
const seeds = [];
const seed = (name, run) => seeds.push({ name, run });

function requireFixture(value, label) {
  if (value === undefined || value === null) {
    throw new Error(`dependent fixture "${label}" is unavailable`);
  }
  return value;
}

const SERP_PRODUCTS = [
  { asin: "B0SERP0001", title: "Northstar Countertop Ice Maker", brand: "Northstar", price: 129.99, rating: 4.6, sponsored: false },
  { asin: "B0SERP0002", title: "Acme Bullet Ice Maker", brand: "Acme", price: 109.99, rating: 4.4, sponsored: true },
  { asin: "B0SERP0003", title: "Budget Nugget Ice Maker", brand: "Budget", price: 79.99, rating: 4.1, sponsored: false }
];

const CATEGORY_PRODUCTS = [
  { rank: 1, asin: "B0ACME0001", title: "Acme Ice Maker 26 lb", brand: "Acme", price: 129.99, rating: 4.6 },
  { rank: 2, asin: "B0ACME0002", title: "Acme Nugget Ice Maker", brand: "Acme", price: 189.99, rating: 4.7 },
  { rank: 3, asin: "B0ACME0003", title: "Acme Ice Maker Combo", brand: "Acme", price: 149.99, rating: 4.5 },
  { rank: 4, asin: "B0BUDG0001", title: "Budget Ice Maker 12 lb", brand: "Budget", price: 59.99, rating: 3.8 },
  { rank: 5, asin: "B0BUDG0002", title: "Budget Countertop Ice Maker", brand: "Budget", price: 69.99, rating: 3.9 },
  { rank: 6, asin: "B0BUDG0003", title: "Budget Compact Ice Maker", brand: "Budget", price: 64.99, rating: 3.7 }
];

const serpProductInput = (product) => ({
  asin: product.asin,
  title: product.title,
  brand: product.brand,
  imageUrl: `https://m.media-amazon.com/images/I/${product.asin}.jpg`,
  productUrl: `https://www.amazon.com/dp/${product.asin}`,
  currentPrice: product.price,
  couponText: null,
  currency: "USD",
  rating: product.rating,
  reviewCount: 500,
  isSponsored: product.sponsored,
  isPrime: true,
  dealBadge: null,
  deliveryText: "FREE delivery tomorrow"
});

const bestsellerProductInput = (product) => ({
  rank: product.rank,
  asin: product.asin,
  title: product.title,
  brand: product.brand,
  imageUrl: `https://m.media-amazon.com/images/I/${product.asin}.jpg`,
  productUrl: `https://www.amazon.com/dp/${product.asin}`,
  currentPrice: product.price,
  couponText: null,
  currency: "USD",
  rating: product.rating,
  reviewCount: 800,
  isPrime: true,
  dealBadge: null
});

seed("identity", () => {
  const organizations = store.listOrganizations();
  fixture.orgId = organizations[0]?.id;
  const users = store.listUsers();
  fixture.user = users.find((user) => user.username === "admin") ?? users[0];
  fixture.userId = fixture.user?.id;
});

seed("keyword", () => {
  fixture.keyword = store.createKeyword({
    orgId: requireFixture(fixture.orgId, "orgId"),
    keyword: "countertop ice maker",
    marketplace: "amazon.com",
    priority: "A",
    zipCode: "10001",
    language: "en_US",
    categoryTag: "Home & Kitchen",
    crawlPages: 2
  });
  fixture.keyword2 = store.createKeyword({
    orgId: fixture.orgId,
    keyword: "nugget ice maker",
    marketplace: "amazon.com",
    priority: "B",
    crawlPages: 1
  });
});

seed("category", () => {
  fixture.category = store.createCategoryMonitor({
    orgId: requireFixture(fixture.orgId, "orgId"),
    name: "Ice Makers",
    marketplace: "amazon.com",
    categoryUrl: "https://www.amazon.com/Best-Sellers-Home-Kitchen/zgbs/home-garden/2399939011",
    categoryPath: "Home & Kitchen > Kitchen & Dining > Ice Makers",
    crawlTopN: 6
  });
});

seed("commerceStore", () => {
  fixture.commerceStore = store.createCommerceStore({
    orgId: requireFixture(fixture.orgId, "orgId"),
    name: "Northstar US",
    platform: "amazon",
    marketplace: "amazon.com",
    sellerId: "SELLER-US-1",
    authStatus: "connected",
    status: "active"
  });
});

seed("ownedProduct", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  fixture.product = store.createProduct({
    orgId,
    storeId: fixture.commerceStore?.id ?? null,
    marketplace: "amazon.com",
    sku: "NS-ICE-001",
    asin: "B0TESTOWN1",
    brand: "Northstar",
    title: "Northstar Countertop Ice Maker",
    imageUrl: "https://m.media-amazon.com/images/I/B0TESTOWN1.jpg",
    category: "Ice Makers",
    ownerId: fixture.userId ?? null,
    status: "active",
    dataSource: "manual",
    syncStatus: "manual"
  });
  fixture.product2 = store.createProduct({
    orgId,
    marketplace: "amazon.com",
    sku: "NS-ICE-002",
    asin: "B0TESTOWN2",
    brand: "Northstar",
    title: "Northstar Nugget Ice Maker",
    status: "active",
    dataSource: "manual",
    syncStatus: "manual"
  });
});

seed("serpSnapshots", () => {
  const keyword = requireFixture(fixture.keyword, "keyword");
  fixture.serpSnapshots = [];
  for (const snapshotDate of [yesterday, today]) {
    const snapshots = decorateSnapshotRanks({
      keywordId: keyword.id,
      keyword: keyword.keyword,
      marketplace: keyword.marketplace,
      snapshotDate,
      pageNo: 1,
      productsPerPage: 16,
      products: SERP_PRODUCTS.map(serpProductInput)
    });
    store.insertSnapshots(snapshots);
    if (snapshotDate === today) fixture.serpSnapshots = snapshots;
  }
});

seed("serpSummaries", () => {
  const keyword = requireFixture(fixture.keyword, "keyword");
  for (const snapshotDate of [yesterday, today]) {
    store.replaceKeywordSerpSummaries(keyword.id, snapshotDate, [
      {
        keywordId: keyword.id,
        keyword: keyword.keyword,
        marketplace: keyword.marketplace,
        snapshotDate,
        pageNo: 1,
        resultStart: 1,
        resultEnd: 16,
        resultTotal: snapshotDate === today ? 20_000 : 21_500,
        resultsPerPage: 16,
        resultText: "1-16 of over 20,000 results"
      }
    ]);
  }
});

seed("dailyChanges", () => {
  store.insertDailyChanges(
    [
      {
        asin: "B0SERP0002",
        keyword: "countertop ice maker",
        marketplace: "amazon.com",
        snapshotDate: today,
        yesterdayRank: 5,
        todayRank: 2,
        rankChange: 3,
        yesterdayPrice: 119.99,
        todayPrice: 109.99,
        priceChange: -10,
        priceChangeRate: -0.08,
        yesterdaySponsored: true,
        todaySponsored: true,
        changeType: "rank_up",
        title: "Acme Bullet Ice Maker",
        brand: "Acme"
      }
    ],
    requireFixture(fixture.orgId, "orgId")
  );
});

seed("alerts", () => {
  store.insertAlerts(
    [
      {
        alertDate: today,
        alertType: "price_drop",
        alertLevel: "high",
        keyword: "countertop ice maker",
        asin: "B0SERP0002",
        title: "Acme Bullet Ice Maker",
        brand: "Acme",
        alertContent: "Competitor price dropped 10 USD",
        oldValue: "119.99",
        newValue: "109.99",
        status: "pending"
      }
    ],
    requireFixture(fixture.orgId, "orgId")
  );
});

seed("taskLogs", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  const keyword = fixture.keyword;
  const logs = [
    {
      orgId,
      taskType: "keyword_collect",
      keywordId: keyword?.id ?? null,
      keyword: keyword?.keyword ?? "countertop ice maker",
      marketplace: "amazon.com",
      status: "success",
      startTime: `${today}T01:00:00.000Z`,
      endTime: `${today}T01:01:10.000Z`,
      pageCount: 2,
      successCount: 16,
      failCount: 0,
      errorMessage: null,
      retryCount: 0,
      listMs: 1_300,
      detailMs: 23_000,
      cardCount: 16,
      detailCount: 3
    },
    {
      orgId,
      taskType: "category_collect",
      keywordId: null,
      keyword: "Ice Makers",
      marketplace: "amazon.com",
      status: "failed",
      startTime: `${today}T02:00:00.000Z`,
      endTime: `${today}T02:02:00.000Z`,
      pageCount: 1,
      successCount: 0,
      failCount: 1,
      errorMessage: "navigation timeout",
      retryCount: 1,
      listMs: null,
      detailMs: null,
      cardCount: null,
      detailCount: null
    },
    {
      orgId,
      taskType: "review_voc_collect",
      keywordId: null,
      keyword: "B0TESTOWN1",
      marketplace: "amazon.com",
      status: "success",
      startTime: `${yesterday}T03:00:00.000Z`,
      endTime: `${yesterday}T03:00:40.000Z`,
      pageCount: 2,
      successCount: 20,
      failCount: 0,
      errorMessage: null,
      retryCount: 0,
      criticalPageCount: 1,
      criticalReviewCount: 10,
      topStarPageCount: 1,
      topStarReviewCount: 10
    }
  ];
  for (const log of logs) store.insertTaskLog(log);
});

seed("categorySnapshots", () => {
  const category = requireFixture(fixture.category, "category");
  fixture.categorySnapshots = decorateBestsellerSnapshots({
    categoryId: category.id,
    categoryName: category.name,
    marketplace: category.marketplace,
    snapshotDate: today,
    products: CATEGORY_PRODUCTS.map(bestsellerProductInput)
  });
  const previous = decorateBestsellerSnapshots({
    categoryId: category.id,
    categoryName: category.name,
    marketplace: category.marketplace,
    snapshotDate: yesterday,
    products: CATEGORY_PRODUCTS.map((product) => ({
      ...bestsellerProductInput(product),
      rank: product.rank + 1
    }))
  });
  store.insertCategorySnapshots(fixture.categorySnapshots);
  store.insertCategorySnapshots(previous);
  fixture.previousCategorySnapshots = previous;
});

seed("productMaster", () => {
  store.upsertProductMasterFromCategorySnapshots(fixture.categorySnapshots);
});

seed("brandMatrix", () => {
  const category = requireFixture(fixture.category, "category");
  const matrix = buildBrandMatrixSnapshots({
    category,
    date: today,
    today: fixture.categorySnapshots,
    yesterday: fixture.previousCategorySnapshots ?? []
  });
  store.replaceBrandMatrix(category.id, today, matrix);
});

seed("categorySignals", () => {
  const category = requireFixture(fixture.category, "category");
  store.replaceCategorySignals(category.id, today, [
    {
      signalDate: today,
      categoryId: category.id,
      categoryName: category.name,
      marketplace: category.marketplace,
      signalType: "rank_surge",
      alertLevel: "high",
      asin: "B0ACME0001",
      brand: "Acme",
      title: "Acme Ice Maker 26 lb",
      rank: 1,
      previousRank: 2,
      price: 129.99,
      previousPrice: 139.99,
      content: "Acme climbed to rank 1 while cutting price"
    }
  ]);
});

seed("activityEvents", () => {
  const category = requireFixture(fixture.category, "category");
  store.replaceCategoryActivityEvents(category.id, today, [
    {
      eventKey: `${category.id}:${today}:B0ACME0001:rank_surge`,
      eventDate: today,
      eventType: "rank_surge",
      eventLevel: "high",
      categoryId: category.id,
      categoryName: category.name,
      marketplace: category.marketplace,
      asin: "B0ACME0001",
      brand: "Acme",
      title: "Acme Ice Maker 26 lb",
      priceBefore: 139.99,
      priceAfter: 129.99,
      priceChangeRate: -0.0714,
      reviewCountBefore: 780,
      reviewCountAfter: 800,
      reviewCountChange: 20,
      couponBefore: null,
      couponAfter: "10% off",
      dealType: "coupon",
      rankBefore: 4,
      rankAfter: 1,
      rankChange: 3,
      keywordRankBefore: 6,
      keywordRankAfter: 2,
      eventSummary: "Acme moved from rank 4 to 1 after adding a coupon",
      possibleStrategy: "Coupon-led price push",
      suggestedAction: "Model a matching coupon before the weekend"
    },
    {
      eventKey: `${category.id}:${today}:B0BUDG0001:new_entry_top100`,
      eventDate: today,
      eventType: "new_entry_top100",
      eventLevel: "medium",
      categoryId: category.id,
      categoryName: category.name,
      marketplace: category.marketplace,
      asin: "B0BUDG0001",
      brand: "Budget",
      title: "Budget Ice Maker 12 lb",
      priceBefore: null,
      priceAfter: 59.99,
      priceChangeRate: null,
      couponBefore: null,
      couponAfter: null,
      dealType: null,
      rankBefore: null,
      rankAfter: 4,
      rankChange: 4,
      keywordRankBefore: null,
      keywordRankAfter: 9,
      eventSummary: "Budget entered the top 100",
      possibleStrategy: "Low-price entry",
      suggestedAction: "Track the new entrant for a week"
    }
  ]);
});

seed("priceHistory", () => {
  const category = requireFixture(fixture.category, "category");
  store.replaceProductPriceHistoryForDate(
    category.id,
    today,
    fixture.categorySnapshots,
    fixture.previousCategorySnapshots ?? []
  );
});

seed("bsrHistory", () => {
  const category = requireFixture(fixture.category, "category");
  /* Two consecutive usable dates so /api/bsr/changes (and the diff endpoints)
   * have a previous day to compare against. Yesterday uses a permuted rank set
   * (still 1..N, so the snapshot stays quality "ok") so every ASIN shows a rank
   * movement instead of "unchanged". */
  const total = CATEGORY_PRODUCTS.length;
  const dates = [
    { date: yesterday, rankFor: (product) => total + 1 - product.rank },
    { date: today, rankFor: (product) => product.rank }
  ];
  for (const { date, rankFor } of dates) {
    store.replaceBsrRankHistoryForDate({
      sourceType: "category_bestseller",
      sourceId: category.id,
      date,
      items: CATEGORY_PRODUCTS.map((product, index) => ({
        snapshotDate: date,
        sourceType: "category_bestseller",
        sourceId: category.id,
        sourceName: category.name,
        marketplace: category.marketplace,
        asin: product.asin,
        title: product.title,
        brand: product.brand,
        category: category.name,
        rank: rankFor(product),
        rankUrl: `https://www.amazon.com/b?node=${2_399_939_011 + index}`,
        productUrl: `https://www.amazon.com/dp/${product.asin}`,
        currentPrice: product.price,
        parentRank: null,
        isSpecificRank: true
      }))
    });
  }
});

seed("bsrQuality", () => {
  const category = requireFixture(fixture.category, "category");
  /* The rank-history write already recomputes quality for both seeded dates
   * (6 rows against crawlTopN=6 => "ok"). Add one gap row a couple of days back
   * so the quality/issue endpoints have something to report. */
  store.recordBsrSnapshotQuality({
    snapshotDate: isoDateOffset(today, -2),
    sourceType: "category_bestseller",
    sourceId: category.id,
    sourceName: category.name,
    marketplace: category.marketplace,
    category: category.name,
    expectedCount: 6,
    actualCount: 4,
    uniqueAsinCount: 4,
    uniqueRankCount: 4,
    minRank: 1,
    maxRank: 4,
    qualityStatus: "partial",
    issue: "only 4 of 6 expected rows captured"
  });
});

seed("competitorActionInsights", async () => {
  const category = requireFixture(fixture.category, "category");
  /* Written through the migration helper (the same entry the collection
   * pipeline uses) so the row lands regardless of snapshot-quality gating. */
  const { upsertCompetitorActionInsights } = await import(
    distModule("store/action-insight-migrations.js")
  );
  upsertCompetitorActionInsights(storeHandle.db, [
    {
      insightDate: today,
      sourceType: "category_bestseller",
      sourceId: category.id,
      sourceName: category.name,
      marketplace: category.marketplace,
      category: category.name,
      asin: "B0ACME0001",
      brand: "Acme",
      title: "Acme Ice Maker 26 lb",
      insightType: "brand_push",
      confidence: "high",
      currentRank: 1,
      previousRank: 6,
      rankChange: 5,
      price: 129.99,
      productUrl: "https://www.amazon.com/dp/B0ACME0001",
      evidence: "Acme added a 10% coupon and climbed five ranks",
      inferredAction: "Consider matching the coupon",
      suggestedResponse: "Review our promo calendar"
    },
    {
      insightDate: today,
      sourceType: "category_bestseller",
      sourceId: category.id,
      sourceName: category.name,
      marketplace: category.marketplace,
      category: category.name,
      asin: null,
      brand: "Budget",
      title: "Budget brand concentration",
      insightType: "brand_push",
      confidence: "medium",
      currentRank: null,
      previousRank: null,
      rankChange: null,
      price: null,
      productUrl: null,
      evidence: "Budget holds three of the six tracked slots",
      inferredAction: "Watch for a coordinated price move",
      suggestedResponse: "Track the brand weekly"
    }
  ]);
});

seed("categoryReport", () => {
  const category = requireFixture(fixture.category, "category");
  store.saveCategoryReport(today, category.id, `# Ice Makers ${today}\n\n- Acme leads the category\n`);
});

seed("competitorSources", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  store.upsertCompetitorsFromCategorySnapshots(fixture.categorySnapshots, [], orgId);
  store.upsertCompetitorsFromSnapshots(fixture.serpSnapshots ?? [], orgId);
  fixture.manualCompetitor = store.createManualCompetitor(
    {
      asin: "B0MANUAL01",
      marketplace: "amazon.com",
      title: "Manual tracked competitor",
      brand: "Rival"
    },
    orgId
  );
  fixture.competitors = store.listCompetitors({ orgId });
  fixture.competitor = fixture.competitors[0] ?? fixture.manualCompetitor;
});

seed("queueAndWorker", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  fixture.keywordJob = store.pushJob(
    "keyword",
    requireFixture(fixture.keyword?.id, "keyword.id"),
    today,
    orgId
  );
  fixture.categoryJob = store.pushJob(
    "category",
    requireFixture(fixture.category?.id, "category.id"),
    today,
    orgId
  );
  store.recordWorkerHeartbeat({
    workerId: `pgscan-worker-${schema}`,
    pid: process.pid,
    host: "127.0.0.1",
    startedAt: new Date().toISOString(),
    version: "probe",
    lastStatus: "completed"
  });
  store.recordDetailFailure({
    orgId,
    marketplace: "amazon.com",
    asin: "B0SERP0003",
    error: "detail page timeout",
    nextRetryAt: new Date(Date.now() + 3_600_000).toISOString(),
    cooldownFailureThreshold: 1
  });
});

seed("ownedProductDerived", () => {
  const product = requireFixture(fixture.product, "product");
  for (const date of [yesterday, today]) {
    store.upsertProductDailyMetric({
      productId: product.id,
      date,
      sessions: 320,
      pageViews: 540,
      orders: 12,
      unitsSold: 13,
      salesAmount: 1_599.87,
      buyBoxPercentage: 96,
      conversionRate: 0.0375,
      rating: 4.5,
      reviewCount: 210,
      bsrRank: 1_450,
      inventoryAvailable: 320,
      inventoryDays: 42,
      adSpend: 90,
      adSales: 420,
      acos: 0.214,
      tacos: 0.056,
      grossMargin: 0.36,
      keywordRank: 4,
      dataSource: "manual",
      syncStatus: "manual"
    });
  }
  store.upsertInventorySetting({
    productId: product.id,
    leadTimeDays: 30,
    productionLeadTimeDays: 20,
    inboundLeadTimeDays: 10,
    safetyStockDays: 20,
    targetStockDays: 60,
    minOrderQuantity: 100,
    packSize: 1,
    supplierName: "Acme Manufacturing",
    reorderPointUnits: 250,
    inTransitUnits: 120,
    localWarehouseUnits: 40,
    expectedArrivalDate: addDays(today, 12),
    dataSource: "manual",
    syncStatus: "manual"
  });
  store.upsertProfitSetting({
    productId: product.id,
    purchaseCost: 45,
    inboundFreight: 6,
    fbaFee: 8,
    referralFeeRate: 0.15,
    storageFee: 1.2,
    returnLossRate: 0.03,
    targetMarginRate: 0.3,
    minimumMarginRate: 0.15,
    dealFee: 0,
    dataSource: "manual",
    syncStatus: "manual"
  });
  store.upsertProductListingSnapshot({
    productId: product.id,
    date: today,
    title: "Northstar Countertop Ice Maker, 26 lb in 24 Hours",
    bulletPoints: ["Fast ice in 6 minutes", "Quiet 45 dB operation"],
    description: "Countertop ice maker with self-cleaning cycle.",
    imageUrls: ["https://m.media-amazon.com/images/I/B0TESTOWN1.jpg"],
    coreKeywords: ["countertop ice maker", "portable ice maker"],
    reviewHighlights: ["Works fast"],
    qaGaps: ["Missing dimensions in bullets"],
    rawJson: null,
    dataSource: "manual",
    syncStatus: "manual"
  });
  store.upsertProductReview({
    productId: product.id,
    reviewDate: today,
    externalReviewId: "R-PGSCAN-001",
    rating: 2,
    title: "Noisy unit",
    body: "The fan is loud at night.",
    reviewerName: "Sam",
    variant: "26 lb",
    verifiedPurchase: true,
    helpfulVotes: 4,
    sentiment: "negative",
    topics: ["noise"],
    dataSource: "manual",
    syncStatus: "manual"
  });
  store.upsertProductReview({
    productId: product.id,
    reviewDate: today,
    externalReviewId: "R-PGSCAN-002",
    rating: 5,
    title: "Great ice",
    body: "Ice is clear and fast.",
    reviewerName: "Alex",
    variant: "26 lb",
    verifiedPurchase: true,
    helpfulVotes: 1,
    sentiment: "positive",
    topics: ["ice_quality"],
    dataSource: "manual",
    syncStatus: "manual"
  });
});

seed("adsMetrics", () => {
  const product = requireFixture(fixture.product, "product");
  store.upsertAdDailyMetric({
    orgId: requireFixture(fixture.orgId, "orgId"),
    productId: product.id,
    date: today,
    campaignId: "cmp-exact-1",
    campaignName: "Exact core terms",
    adGroupName: "Ice makers",
    targetText: "countertop ice maker",
    searchTerm: "ice maker countertop",
    matchType: "exact",
    impressions: 12_000,
    clicks: 320,
    spend: 96.5,
    sales: 640,
    orders: 8,
    unitsSold: 8,
    acos: 0.15,
    roas: 6.6,
    cpc: 0.3,
    ctr: 0.0267,
    cvr: 0.025,
    budget: 120,
    budgetUsageRate: 0.8,
    dataSource: "manual",
    syncStatus: "manual"
  });
});

seed("promotion", () => {
  fixture.promotion = store.createPromotionPlan({
    orgId: requireFixture(fixture.orgId, "orgId"),
    storeId: fixture.commerceStore?.id ?? null,
    productId: fixture.product?.id ?? null,
    name: "Prime Day ice maker deal",
    type: "prime_day",
    marketplace: "amazon.com",
    startDate: today,
    endDate: addDays(today, 10),
    status: "ready",
    targetPrice: 119.99,
    budget: 500,
    inventoryTarget: 240,
    notes: "Push the 26 lb model",
    createdBy: fixture.userId ?? null
  });
});

seed("insightEvents", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  const base = {
    eventDate: today,
    asin: "B0SERP0002",
    brand: "Acme",
    categoryId: fixture.category?.id ?? null,
    keywordId: fixture.keyword?.id ?? null,
    eventLevel: "P0",
    eventSummary: "Acme dropped price by 10 USD and moved to rank 2.",
    attributionTags: ["PRICE_DRIVEN"],
    evidence: {
      marketplace: "amazon.com",
      categoryName: "Ice Makers",
      priceBefore: 119.99,
      priceAfter: 109.99,
      rankBefore: 5,
      rankAfter: 2,
      evidenceItems: ["Consecutive SERP snapshots", "Coupon active"]
    },
    scoreTotal: 82,
    scoreLevel: "A",
    scoreBreakdown: {
      rankingScore: 20,
      productScore: 15,
      promoScore: 30,
      brandScore: 7,
      riskScore: 10,
      reasons: ["Price pressure", "Rank jump"]
    },
    suggestedAction: "Review our price safety line before responding.",
    status: "TODO",
    reviewDueDate: null,
    reviewResult: null,
    userNote: null
  };
  fixture.events = store.upsertInsightEvents([
    {
      ...base,
      id: "pgscan-price-drop",
      eventType: "PRICE_DROP",
      eventTitle: "Acme price dropped",
      /* Due today so /api/insight-events/review-due is not empty. */
      reviewDueDate: today
    },
    {
      ...base,
      id: "pgscan-rank-surge",
      asin: "B0SERP0001",
      brand: "Northstar",
      eventType: "RANK_SURGE",
      eventLevel: "P1",
      eventTitle: "Northstar jumped into the top 3",
      eventSummary: "Our own ASIN climbed from rank 6 to rank 1.",
      scoreLevel: "B",
      attributionTags: ["ORGANIC_STRENGTH"]
    },
    {
      ...base,
      id: "pgscan-listing-changed",
      asin: "B0BUDG0001",
      brand: "Budget",
      eventType: "LISTING_CHANGED",
      eventLevel: "P2",
      eventTitle: "Budget rewrote the listing",
      eventSummary: "Bullet points changed and one image was replaced.",
      attributionTags: ["NO_CLEAR_DRIVER"]
    }
  ]);
  fixture.event = fixture.events[0];
  fixture.rankSurgeEvent = fixture.events[1];
  store.upsertAsinWatchState({
    orgId,
    asin: "B0SERP0002",
    watchLevel: "CORE",
    watchReason: "Aggressive pricing",
    firstWatchDate: today,
    lastEventDate: today,
    note: "Watch daily"
  });
});

seed("tasks", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  const base = {
    orgId,
    sourceType: "manual",
    sourceId: null,
    description: "Match Acme's coupon on the 26 lb model.",
    taskType: "price",
    priority: "P1",
    assigneeId: fixture.userId ?? null,
    dueDate: addDays(today, 3),
    relatedAsin: "B0SERP0002",
    relatedKeyword: fixture.keyword?.keyword ?? null,
    relatedBrand: "Acme",
    relatedCategoryId: fixture.category?.id ?? null,
    aiRecommendation: "Hold price, add a 10% coupon instead.",
    createdBy: fixture.userId ?? null
  };
  fixture.task = store.createTask({ ...base, title: "Respond to Acme price move" });
  fixture.task2 = store.createTask({
    ...base,
    title: "Refresh listing bullets",
    taskType: "listing",
    priority: "P2"
  });
  store.addTaskNote({
    taskId: fixture.task.id,
    authorId: fixture.userId ?? null,
    body: "Checked the SERP, the coupon is live."
  });
});

seed("taskEventLink", () => {
  const surge = requireFixture(fixture.rankSurgeEvent ?? fixture.event, "insight event");
  store.linkEventToTask(surge.id, requireFixture(fixture.task?.id, "task.id"));
  store.linkEventToTask(
    requireFixture(fixture.event?.id, "event.id"),
    requireFixture(fixture.task2?.id, "task2.id")
  );
});

seed("insightEventNote", () => {
  store.updateInsightEventNote(
    requireFixture(fixture.event?.id, "event.id"),
    "Verified the coupon on the SERP; passing this to pricing.",
    requireFixture(fixture.orgId, "orgId")
  );
});

seed("competitorReviewSamples", () => {
  const competitor = requireFixture(fixture.competitor, "competitor");
  store.replaceCompetitorReviewSamples({
    orgId: requireFixture(fixture.orgId, "orgId"),
    marketplace: competitor.marketplace,
    asin: competitor.asin,
    snapshotDate: today,
    samples: [
      {
        reviewDate: today,
        externalReviewId: "CMP-SAMPLE-1",
        rating: 2,
        title: "Loud compressor",
        body: "The compressor is very loud at night.",
        reviewerName: "Pat",
        verifiedPurchase: true,
        helpfulVotes: 3
      },
      {
        reviewDate: today,
        externalReviewId: "CMP-SAMPLE-2",
        rating: 5,
        title: "Fast clear ice",
        body: "Makes clear ice quickly.",
        reviewerName: "Jo",
        verifiedPurchase: true,
        helpfulVotes: 1
      }
    ]
  });
});

seed("sops", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  fixture.sop = store.createSop({
    orgId,
    title: "Respond to a competitor coupon",
    category: "price_action",
    bodyMd: "# Steps\n\n1. Verify the coupon.\n2. Recompute margin.\n3. Decide match/hold.\n",
    sourceTaskId: null,
    tags: ["price", "coupon"],
    createdBy: fixture.userId ?? null
  });
  fixture.publishedSop = store.createSop({
    orgId,
    title: "Weekly listing health review",
    category: "listing_optimization",
    bodyMd: "# Weekly review\n\n- Check bullets\n- Check images\n",
    tags: ["listing"],
    createdBy: fixture.userId ?? null
  });
  store.publishSop(fixture.publishedSop.id);
});

seed("dataSources", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  fixture.spApiSource = store.createDataSource({
    orgId,
    name: "US SP-API",
    sourceType: "amazon_sp_api",
    marketplace: "amazon.com",
    status: "connected",
    syncStatus: "success",
    ownerId: fixture.userId ?? null,
    notes: "Primary sales feed"
  });
  fixture.fileSource = store.createDataSource({
    orgId,
    name: "Weekly ERP export",
    sourceType: "csv_import",
    marketplace: "amazon.com",
    status: "connected",
    syncStatus: "manual",
    ownerId: fixture.userId ?? null,
    notes: "Costs and inventory"
  });
});

seed("dataSourceDerived", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  const source = requireFixture(fixture.spApiSource, "spApiSource");
  const storeId = requireFixture(fixture.commerceStore?.id, "commerceStore.id");
  fixture.syncRun = store.createDataSourceSyncRun({
    orgId,
    dataSourceId: source.id,
    operation: "sp_api_sales_traffic_daily_sync",
    domain: "sales_traffic",
    trigger: "manual",
    mode: "incremental",
    credentialVersion: 1,
    idempotencyKey: `pgscan-${schema}-sales`,
    marketplaces: ["US"],
    initiatedById: fixture.userId ?? null
  });
  store.finishDataSourceSyncRun(fixture.syncRun.id, {
    status: "success",
    totalRows: 12,
    importedRows: 12,
    failedRows: 0,
    createdRecords: 10,
    updatedRecords: 2,
    checkpointSummary: "page 1 of 1"
  });
  store.promoteSpApiSalesTrafficFacts([
    {
      orgId,
      dataSourceId: source.id,
      syncRunId: fixture.syncRun.id,
      commerceStoreId: storeId,
      marketplace: "US",
      businessDate: today,
      scope: "store_daily",
      salesAmount: 4_320.5,
      orders: 42,
      unitsSold: 45,
      currency: "USD"
    }
  ]);
  store.upsertDataSourceDomainHealth({
    orgId,
    dataSourceId: source.id,
    commerceStoreId: storeId,
    marketplace: "US",
    domain: "sales_traffic",
    status: "success",
    lastAttemptAt: new Date().toISOString(),
    lastSuccessAt: new Date().toISOString(),
    sourceTime: new Date().toISOString()
  });
  fixture.mappingIssue = store.upsertDataSourceMappingIssue({
    orgId,
    dataSourceId: source.id,
    commerceStoreId: storeId,
    marketplace: "US",
    domain: "sales_traffic",
    issueType: "unknown_sku",
    sellerSku: "ERP-UNKNOWN-1",
    sourceAsin: "B0UNKNOWN1",
    candidateProductIds: [],
    runId: fixture.syncRun.id
  });
  const fileSource = requireFixture(fixture.fileSource, "fileSource");
  fixture.fileSyncRun = store.createDataSourceSyncRun({
    orgId,
    dataSourceId: fileSource.id,
    operation: "product_csv_import",
    trigger: "manual",
    idempotencyKey: `pgscan-${schema}-file-import`,
    initiatedById: fixture.userId ?? null
  });
  store.finishDataSourceSyncRun(fixture.fileSyncRun.id, {
    status: "success",
    totalRows: 3,
    importedRows: 3,
    failedRows: 0,
    createdRecords: 2,
    updatedRecords: 1,
    checkpointSummary: "single sheet"
  });
  store.createDataSourceOverrideAudit({
    orgId,
    dataSourceId: fileSource.id,
    syncRunId: fixture.fileSyncRun.id,
    productId: requireFixture(fixture.product?.id, "product.id"),
    domain: "sales_traffic",
    effectiveDate: today,
    fieldName: "salesAmount",
    previousDataSourceId: source.id,
    previousSyncRunId: fixture.syncRun.id,
    previousValue: 1_500,
    newValue: 1_680,
    overriddenById: requireFixture(fixture.userId, "userId"),
    reason: "ERP export corrected the daily sales figure",
    restoreOnSpApiSuccess: false
  });
});

seed("notifications", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  fixture.schedule = store.createNotificationSchedule(
    {
      name: "Daily ops email",
      channel: "email",
      target: "ops@example.com",
      sendTime: "09:00",
      timezone: "Asia/Shanghai",
      status: "enabled"
    },
    orgId
  );
  store.insertNotificationSendLog({
    orgId,
    scheduleId: fixture.schedule.id,
    scheduleName: fixture.schedule.name,
    channel: "email",
    target: "ops@example.com",
    reportDate: today,
    status: "success",
    message: "Daily report sent",
    errorMessage: null,
    sentAt: new Date().toISOString()
  });
});

seed("reports", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  const targetDate = today;
  store.saveDailyReport(
    targetDate,
    fixture.keyword?.keyword ?? "countertop ice maker",
    `# Daily report ${targetDate}\n\n- Acme cut price\n`,
    orgId
  );
  store.saveDailyReportArchive({
    orgId,
    reportDate: targetDate,
    markdown: `# Cross-border ops daily report ${targetDate}\n\n- Price pressure from Acme\n- 2 open tasks\n`,
    coverageStatus: "complete",
    coverage: {
      ownSkuMetrics: 2,
      keywordSnapshots: 16,
      categorySnapshots: 6,
      competitorChanges: 1,
      bsrChanges: 3,
      insightEvents: 3,
      adsMetrics: 1,
      inventoryPlans: 1,
      openTasks: 1
    },
    signalCount: 3,
    riskCount: 1,
    taskCount: 1,
    generatedBy: fixture.userId ?? null
  });
  store.savePeriodReportArchive({
    orgId,
    period: "weekly",
    startDate: addDays(targetDate, -6),
    endDate: targetDate,
    markdown: `# Cross-border ops weekly report ${addDays(targetDate, -6)} - ${targetDate}\n\n- Acme pressure continued\n`,
    coverageStatus: "complete",
    coverage: {
      productMetrics: 2,
      marketplaces: 1,
      insightEvents: 3,
      adsMetrics: 1,
      listingHealthItems: 1,
      reviews: 2,
      completedTasks: 0
    },
    salesMarketplaceCount: 1,
    insightCount: 3,
    completedTaskCount: 0,
    generatedBy: fixture.userId ?? null
  });
});

seed("reviewDocuments", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  const keyword = requireFixture(fixture.keyword, "keyword");
  store.importReviewDocuments(orgId, [
    {
      marketplace: "amazon.com",
      asin: "B0SERP0002",
      documentType: "review",
      externalId: `pgscan-${keyword.id}-1`,
      rating: 2,
      reviewedAt: today,
      title: "Loud at night",
      content: "The fan is loud and the ice melts quickly.",
      sourceType: "synthetic",
      sourceReference: "pgscan fixture",
      authorizationReference: null,
      embedding: null
    },
    {
      marketplace: "amazon.com",
      asin: "B0SERP0002",
      documentType: "review",
      externalId: `pgscan-${keyword.id}-2`,
      rating: 5,
      reviewedAt: today,
      title: "Fast and clear ice",
      content: "Makes clear ice quickly and quietly.",
      sourceType: "synthetic",
      sourceReference: "pgscan fixture",
      authorizationReference: null,
      embedding: null
    }
  ]);
  const documents = store.listReviewDocuments({
    orgId,
    marketplace: "amazon.com",
    sourceType: "synthetic",
    limit: 10
  });
  fixture.reviewDocuments = documents;
  fixture.reviewDocument =
    documents.find((document) => document.externalId === `pgscan-${keyword.id}-1`) ?? documents[0];
});

seed("reviewAnnotations", () => {
  const document = requireFixture(fixture.reviewDocument, "reviewDocument");
  fixture.reviewAnnotation = store.saveReviewIssueAnnotations({
    orgId: requireFixture(fixture.orgId, "orgId"),
    documentId: document.id,
    documentContentHash: document.contentHash,
    taxonomyVersion: "review-voc-v1",
    labels: [
      {
        issueCode: "noise",
        polarity: "complaint",
        evidenceQuote: "The fan is loud",
        confidence: 1
      }
    ],
    labelingMethod: "human",
    modelId: null,
    reviewedBy: fixture.userId ?? null
  })[0];
});

seed("agentRun", () => {
  const orgId = requireFixture(fixture.orgId, "orgId");
  const userId = requireFixture(fixture.userId, "userId");
  fixture.agentSession = store.createAgentSession({
    orgId,
    userId,
    title: "Probe session"
  });
  fixture.agentRun = store.createAgentRun({
    sessionId: fixture.agentSession.id,
    orgId,
    userId,
    taskType: "investigation",
    input: "Why did Acme climb to rank 1?",
    model: "probe-model",
    fallbackModel: "probe-model-fallback"
  });
  store.appendAgentMessage({
    sessionId: fixture.agentSession.id,
    runId: fixture.agentRun.id,
    role: "user",
    content: "Why did Acme climb to rank 1?"
  });
  store.appendAgentRunEvent({ runId: fixture.agentRun.id, type: "run.created" });
  store.appendAgentRunEvent({
    runId: fixture.agentRun.id,
    type: "tool.completed",
    payload: { toolName: "get_category_snapshot" }
  });
  const step = store.createAgentStep({ runId: fixture.agentRun.id, title: "Inspect category snapshots" });
  store.completeAgentStep(step.id, "completed");
  const toolCall = store.createAgentToolCall({
    runId: fixture.agentRun.id,
    stepId: step.id,
    toolName: "get_category_snapshot",
    arguments: { categoryId: fixture.category?.id ?? 1 }
  });
  store.completeAgentToolCall(toolCall.id, {
    status: "completed",
    result: {
      evidenceRecords: [
        {
          reference: {
            kind: "category",
            id: "category-1",
            label: "Ice Makers",
            observedAt: new Date().toISOString()
          },
          recordType: "category_snapshot",
          recordId: "category-1",
          marketplace: "amazon.com",
          asin: null,
          categoryId: fixture.category?.id ?? 1,
          categoryName: "Ice Makers",
          keywordId: null,
          date: today,
          currency: "USD",
          values: { rank: 1, price: 129.99 }
        }
      ],
      freshness: { status: "fresh", checkedAt: new Date().toISOString(), datasets: [] },
      dataGaps: [],
      warnings: []
    }
  });
  fixture.actionProposal = store.createActionProposal({
    runId: fixture.agentRun.id,
    orgId,
    actionType: "create_task",
    title: "Create a coupon response task",
    payload: { taskType: "price" },
    riskLevel: "L2",
    idempotencyKey: `pgscan-${schema}-proposal-1`
  });
  store.recordActionApproval({
    proposalId: fixture.actionProposal.id,
    userId,
    decision: "approved"
  });
});

seed("aiRun", () => {
  fixture.aiRun = store.createAiRun({
    orgId: requireFixture(fixture.orgId, "orgId"),
    agentType: "daily_operator",
    inputContextJson: JSON.stringify({ date: today }),
    output: {
      summary: "Acme is applying price pressure.",
      recommended_actions: [
        { action: "Add a 10% coupon to the 26 lb model", priority: "P1", rationale: "Protect rank 2" }
      ]
    },
    model: "probe-model",
    status: "success",
    tokenUsage: 1_200
  });
});

seed("agentOs", () => {
  const organizationId = requireFixture(fixture.orgId, "orgId");
  fixture.agentOsGoal = store.agentOs.createGoal({
    organizationId,
    type: "growth",
    metric: "salesAmount",
    targetValue: 20_000,
    currentValue: 4_320.5,
    status: "ACTIVE",
    priority: 1,
    constraints: { maxAcos: 0.3 }
  });
  fixture.agentOsMemory = store.agentOs.createMemoryEntry({
    organizationId,
    memoryType: "competitive_playbook",
    subjectType: "brand",
    subjectId: "Acme",
    title: "Acme promo cadence",
    content: { cadence: "monthly coupon", magnitude: 0.1 },
    tags: ["pricing", "promo"],
    confidence: 0.8
  });
  fixture.agentOsWorkflowRun = store.agentOs.createWorkflowRun({
    organizationId,
    workflowId: "ranking-jump-analysis",
    triggerType: "manual",
    triggerSource: "probe",
    status: "COMPLETED",
    startedAt: new Date().toISOString(),
    context: { date: today },
    plan: { steps: ["collect", "analyze"] },
    result: { summary: "Acme price-driven" }
  });
  fixture.agentOsAction = store.agentOs.createActionProposal({
    organizationId,
    workflowRunId: fixture.agentOsWorkflowRun.id,
    goalId: fixture.agentOsGoal.id,
    type: "price_adjustment",
    targetType: "sku",
    targetId: "NS-ICE-001",
    currentValue: 129.99,
    proposedValue: 119.99,
    reason: "Match Acme coupon",
    evidence: { source: "serp" },
    expectedImpact: { marginDelta: -0.02 },
    riskLevel: "MEDIUM",
    confidence: 0.7,
    requiresApproval: true
  });
  store.agentOsActionExecutions.createActionExecution({
    organizationId,
    actionProposalId: fixture.agentOsAction.id,
    idempotencyKey: `pgscan-${schema}-agent-os-exec-1`,
    executor: "probe"
  });
});

seed("agentOsIntelligence", () => {
  const organizationId = requireFixture(fixture.orgId, "orgId");
  fixture.opportunity = store.agentOsIntelligence.createOpportunity({
    organizationId,
    type: "price_gap",
    title: "Mid-tier price gap at 119.99",
    summary: "No competitor sits between 109.99 and 129.99.",
    signal: { gapWidth: 20 },
    score: 0.72,
    confidence: 0.6,
    status: "READY"
  });
  fixture.decision = store.agentOsIntelligence.createDecision({
    organizationId,
    issue: "Should we match the Acme coupon?",
    rootCauses: [{ cause: "price pressure" }],
    evidence: { snapshots: 2 },
    options: [{ option: "match" }, { option: "hold" }],
    recommendedOption: { option: "match" },
    status: "PROPOSED",
    sourceOpportunityId: fixture.opportunity.id
  });
  fixture.experiment = store.agentOsIntelligence.createExperiment({
    organizationId,
    title: "10% coupon experiment",
    hypothesis: { statement: "A 10% coupon recovers rank 2" },
    before: { rank: 4 },
    after: { rank: 2 },
    delta: { rank: -2 },
    confidence: 0.55,
    status: "OBSERVING",
    sourceOpportunityId: fixture.opportunity.id,
    sourceDecisionId: fixture.decision.id
  });
});

seed("alertRuleConfig", () => {
  const rules = store.listAlertRules({ orgId: requireFixture(fixture.orgId, "orgId") });
  fixture.alertRule = rules[0] ?? null;
  if (fixture.alertRule) {
    store.upsertAlertRuleConfig({
      orgId: fixture.orgId,
      ruleId: fixture.alertRule.ruleId,
      enabled: true,
      severity: "high",
      notes: "Tuned by the PostgreSQL route probe",
      updatedBy: fixture.userId ?? null
    });
    fixture.alertRule = store.getAlertRule(fixture.orgId, fixture.alertRule.ruleId);
  }
});

/* ------------------------------------------------------------------ */
/* Route plan                                                          */
/* ------------------------------------------------------------------ */

/**
 * Every planned GET route. `params` are substituted into the Express-style
 * path, `query` is appended verbatim. Routes missing from this table are still
 * probed (with no parameters) so a newly added route shows up as "unplanned".
 */
const routePlan = [
  { path: "/api-docs", note: "static API docs page (no database)" },
  { path: "/api/openapi.json" },
  { path: "/api/health" },
  { path: "/api/ready" },
  { path: "/api/auth/me" },
  { path: "/api/users" },

  /* dashboard */
  { path: "/api/dashboard/summary", query: { date: today } },
  { path: "/api/dashboard/today-actions", query: { limit: 5, date: today } },
  { path: "/api/dashboard/events-feed", query: { date: today, limit: 5 } },

  /* keywords + SERP */
  { path: "/api/keywords" },
  { path: "/api/keywords/rank-matrix", query: { date: today } },
  { path: "/api/keywords/:id/detail", params: { id: () => fixture.keyword?.id }, query: { date: today } },
  { path: "/api/keywords/:id/history", params: { id: () => fixture.keyword?.id }, query: { date: today } },
  { path: "/api/keywords/:id/market-size", params: { id: () => fixture.keyword?.id }, query: { date: today, days: 30 } },
  { path: "/api/snapshots", query: { limit: 5 } },
  { path: "/api/changes", query: { date: today } },
  { path: "/api/alerts", query: { date: today, limit: 5 } },
  { path: "/api/task-logs", query: { limit: 5 } },

  /* categories + BSR */
  { path: "/api/categories" },
  { path: "/api/categories/:id/detail", params: { id: () => fixture.category?.id }, query: { date: today } },
  { path: "/api/categories/:id/brand-quadrant", params: { id: () => fixture.category?.id }, query: { date: today } },
  {
    path: "/api/categories/:id/diff",
    params: { id: () => fixture.category?.id },
    query: { date: today, compareDate: yesterday }
  },
  { path: "/api/category-signals", query: { date: today, limit: 5 } },
  { path: "/api/bsr/categories" },
  { path: "/api/bsr/snapshots", query: { date: today, limit: 5 } },
  { path: "/api/bsr/diff", query: { categoryId: () => fixture.category?.id, date: today, compareDate: yesterday } },
  { path: "/api/bsr/brand-matrix", query: { date: today, limit: 5 } },
  { path: "/api/bsr/new-risers", query: { date: today, limit: 5 } },
  { path: "/api/bsr/history", query: { date: today, limit: 5 } },
  { path: "/api/bsr/quality", query: { date: today, limit: 5 } },
  { path: "/api/bsr/changes", query: { date: today, limit: 5 } },
  { path: "/api/activity-events", query: { date: today, limit: 5 } },
  { path: "/api/product-price-history", query: { limit: 5 } },
  { path: "/api/action-insights", query: { limit: 5 } },
  {
    path: "/api/brand-playbooks",
    query: { categoryId: () => fixture.category?.id, brand: "Acme", date: today, windowDays: 30 }
  },
  { path: "/api/reports/category", query: { date: today, categoryId: () => fixture.category?.id } },

  /* competitors */
  { path: "/api/competitors" },
  { path: "/api/competitors/kpis" },
  { path: "/api/competitor-folders" },
  { path: "/api/competitors/:id", params: { id: () => fixture.competitor?.id } },
  {
    path: "/api/competitors/:id/snapshots",
    params: { id: () => fixture.competitor?.id },
    query: { limit: 5 }
  },
  { path: "/api/competitors/:id/timeline", params: { id: () => fixture.competitor?.id } },
  {
    path: "/api/competitors/:asin/reviews",
    params: { asin: () => fixture.competitor?.asin ?? "B0SERP0002" },
    query: { limit: 5 }
  },
  {
    path: "/api/competitors/:asin/link",
    params: { asin: () => fixture.competitor?.asin ?? "B0SERP0002" },
    query: { keywordId: () => fixture.keyword?.id }
  },
  {
    path: "/api/competitors/:asin/open",
    params: { asin: () => fixture.competitor?.asin ?? "B0SERP0002" },
    query: { keywordId: () => fixture.keyword?.id }
  },
  { path: "/api/category-products/:asin/link", params: { asin: () => "B0ACME0001" }, query: { categoryId: () => fixture.category?.id } },
  { path: "/api/category-products/:asin/open", params: { asin: () => "B0ACME0001" }, query: { categoryId: () => fixture.category?.id } },
  { path: "/api/products/:asin/activity-calendar", params: { asin: () => "B0ACME0001" }, query: { date: today, limitDays: 30 } },

  /* own products */
  { path: "/api/products", query: { limit: 5 } },
  { path: "/api/products/:id", params: { id: () => fixture.product?.id }, query: { date: today } },
  { path: "/api/products/:id/metrics", params: { id: () => fixture.product?.id }, query: { limit: 5 } },
  { path: "/api/products/:id/risk-score", params: { id: () => fixture.product?.id }, query: { date: today } },
  { path: "/api/products/:id/opportunity-score", params: { id: () => fixture.product?.id }, query: { date: today } },
  { path: "/api/products/:id/operations", params: { id: () => fixture.product?.id }, query: { date: today } },
  { path: "/api/products/:id/inventory-plan", params: { id: () => fixture.product?.id }, query: { date: today } },
  { path: "/api/products/:id/profit-plan", params: { id: () => fixture.product?.id }, query: { date: today } },
  { path: "/api/products/:id/listing-health", params: { id: () => fixture.product?.id }, query: { date: today } },
  { path: "/api/products/:id/review-voc", params: { id: () => fixture.product?.id }, query: { date: today } },
  { path: "/api/products/:id/reviews", params: { id: () => fixture.product?.id }, query: { limit: 5 } },
  { path: "/api/listing-health", query: { date: today, limit: 5 } },
  { path: "/api/inventory/plans", query: { date: today, limit: 5 } },
  { path: "/api/profit/plans", query: { date: today, limit: 5 } },
  { path: "/api/ads/summary", query: { date: today, limit: 5 } },
  { path: "/api/ads/metrics", query: { date: today, limit: 5 } },
  { path: "/api/promotions", query: { limit: 5 } },
  { path: "/api/stores", query: { limit: 5 } },
  { path: "/api/review-voc", query: { limit: 5 } },
  { path: "/api/data-quality/coverage", query: { from: yesterday, to: today, limit: 50 } },

  /* insight events + watch states */
  { path: "/api/insight-events", query: { limit: 5 } },
  { path: "/api/events", query: { limit: 5 } },
  { path: "/api/insight-events/top-summary/filter-options", query: { date: today } },
  { path: "/api/insight-events/top-summary", query: { date: today, limit: 5 } },
  { path: "/api/insight-events/review-due", query: { limit: 5 } },
  { path: "/api/insight-events/trend", query: { endDate: today, days: 7 } },
  { path: "/api/insight-events/:id", params: { id: () => fixture.event?.id } },
  { path: "/api/events/:id", params: { id: () => fixture.event?.id } },
  { path: "/api/insight-events/:id/notes", params: { id: () => fixture.event?.id } },
  { path: "/api/insight-events/:id/tasks", params: { id: () => fixture.event?.id } },
  { path: "/api/insights/:id/tasks", params: { id: () => fixture.rankSurgeEvent?.id ?? fixture.event?.id } },
  { path: "/api/asin-watch-states" },

  /* tasks + SOPs + rules */
  { path: "/api/tasks", query: { limit: 5 } },
  { path: "/api/tasks/execution.csv" },
  { path: "/api/tasks/team-performance", query: { days: 30 } },
  { path: "/api/tasks/:id", params: { id: () => fixture.task?.id } },
  { path: "/api/tasks/:id/detail", params: { id: () => fixture.task?.id } },
  { path: "/api/tasks/:id/notes", params: { id: () => fixture.task?.id } },
  { path: "/api/tasks/:id/events", params: { id: () => fixture.task?.id } },
  { path: "/api/sops", query: { limit: 5 } },
  { path: "/api/sops/page", query: { limit: 5 } },
  { path: "/api/sops/:id", params: { id: () => fixture.sop?.id } },
  { path: "/api/rules" },
  { path: "/api/rules/:ruleId", params: { ruleId: () => fixture.alertRule?.ruleId } },

  /* retention / collectors */
  { path: "/api/collect/jobs", query: { limit: 5 } },
  { path: "/api/collect/jobs/:id", params: { id: () => fixture.keywordJob?.id } },
  { path: "/api/collect/freshness" },
  { path: "/api/collect/queue-stats" },
  { path: "/api/collect/worker-status" },
  { path: "/api/collectors/jobs", query: { limit: 5 } },
  { path: "/api/collectors/jobs/:id", params: { id: () => fixture.categoryJob?.id } },
  { path: "/api/collectors/logs", query: { limit: 5 } },
  { path: "/api/collectors/logs/page", query: { limit: 5 } },
  { path: "/api/collectors/freshness" },
  { path: "/api/collectors/detail-cache" },
  { path: "/api/collectors/browser-pool" },
  { path: "/api/collectors/overview" },
  { path: "/api/collectors/alerts" },
  { path: "/api/collectors/limits" },
  { path: "/api/collectors/queue-summary" },
  { path: "/api/collectors/queue-stats" },
  { path: "/api/collectors/keyword-serp-coverage", query: { days: 7 } },
  { path: "/api/collectors/throughput", query: { days: 7 } },
  { path: "/api/collectors/failure-summary", query: { days: 7 } },
  { path: "/api/collectors/bsr-quality-issues", query: { days: 7, limit: 20 } },
  { path: "/api/collectors/keyword-coverage", query: { days: 7 } },
  { path: "/api/collectors/bsr-quality-summary", query: { days: 7 } },
  { path: "/api/collectors/review-critical-stats", query: { days: 30 } },
  { path: "/api/collectors/detail-retries", query: { limit: 5 } },
  { path: "/api/collectors/duration-trend", query: { days: 7 } },
  { path: "/api/collectors/worker-status" },

  /* data sources */
  { path: "/api/data-sources", query: { limit: 5 } },
  { path: "/api/data-sources/:id/health", params: { id: () => fixture.spApiSource?.id } },
  { path: "/api/data-sources/:id/mapping-issues", params: { id: () => fixture.spApiSource?.id }, query: { limit: 5 } },
  { path: "/api/data-sources/:id/overrides", params: { id: () => fixture.fileSource?.id ?? fixture.spApiSource?.id }, query: { limit: 5 } },
  { path: "/api/data-sources/:id/runs", params: { id: () => fixture.spApiSource?.id }, query: { limit: 5 } },

  /* reports */
  { path: "/api/reports/daily", query: { date: today } },
  { path: "/api/reports/daily/archive", query: { date: today } },
  { path: "/api/reports/daily/readiness", query: { date: today } },
  { path: "/api/reports/daily/history", query: { limit: 5 } },
  { path: "/api/reports/daily.md", query: { date: today } },
  { path: "/api/reports/daily.xlsx", query: { date: today } },
  { path: "/api/reports/period/archive", query: { period: "weekly", endDate: today } },
  { path: "/api/reports/period/history", query: { period: "weekly", limit: 5 } },
  { path: "/api/reports/period.md", query: { period: "weekly", endDate: today } },
  { path: "/api/reports/insights/period", query: { period: "weekly", endDate: today } },

  /* review documents */
  { path: "/api/review-documents", query: { sourceType: "synthetic", limit: 5 } },
  { path: "/api/review-documents/index-status", query: { marketplace: "amazon.com", asins: "B0SERP0002", sourceType: "synthetic" } },
  { path: "/api/review-documents/:id", params: { id: () => fixture.reviewDocument?.id } },
  { path: "/api/review-documents/:id/annotations", params: { id: () => fixture.reviewDocument?.id }, query: { limit: 5 } },
  { path: "/api/review-annotations/:id", params: { id: () => fixture.reviewAnnotation?.id } },

  /* notifications */
  { path: "/api/notifications/schedules" },
  { path: "/api/notifications/logs", query: { limit: 5 } },

  /* AI + agent */
  { path: "/api/ai/runs", query: { limit: 5 } },
  { path: "/api/ai/quality", query: { days: 30 } },
  { path: "/api/agent/sessions", query: { limit: 5 } },
  { path: "/api/agent/sessions/:id", params: { id: () => fixture.agentSession?.id } },
  { path: "/api/agent/runs", query: { limit: 5 } },
  { path: "/api/agent/runs/:id", params: { id: () => fixture.agentRun?.id } },
  {
    path: "/api/agent/runs/:id/evidence",
    params: { id: () => fixture.agentRun?.id },
    query: { kind: "category", id: "category-1" }
  },
  { path: "/api/agent/actions", query: { limit: 5 } },
  { path: "/api/agent/audit", query: { limit: 5 } },
  { path: "/api/agent/quality" },

  /* agent OS */
  { path: "/api/agent-os/goals", query: { limit: 5 } },
  { path: "/api/agent-os/goals/:id", params: { id: () => fixture.agentOsGoal?.id } },
  { path: "/api/agent-os/memory", query: { limit: 5 } },
  { path: "/api/agent-os/memory/:id", params: { id: () => fixture.agentOsMemory?.id } },
  { path: "/api/agent-os/workflows/runs", query: { limit: 5 } },
  { path: "/api/agent-os/workflows/runs/:id", params: { id: () => fixture.agentOsWorkflowRun?.id } },
  { path: "/api/agent-os/workflows/templates" },
  { path: "/api/agent-os/actions", query: { limit: 5 } },
  { path: "/api/agent-os/actions/:id", params: { id: () => fixture.agentOsAction?.id } },
  { path: "/api/agent-os/actions/:id/execution", params: { id: () => fixture.agentOsAction?.id } },
  { path: "/api/agent-os/opportunities", query: { limit: 5 } },
  { path: "/api/agent-os/opportunities/:id", params: { id: () => fixture.opportunity?.id } },
  { path: "/api/agent-os/decisions", query: { limit: 5 } },
  { path: "/api/agent-os/decisions/:id", params: { id: () => fixture.decision?.id } },
  { path: "/api/agent-os/experiments", query: { limit: 5 } },
  { path: "/api/agent-os/experiments/:id", params: { id: () => fixture.experiment?.id } },
  { path: "/api/agent-os/signals", query: { limit: 5 } },
  { path: "/api/agent-os/signals/:id", params: { id: () => fixture.rankSurgeEvent?.id } },
  { path: "/api/agent-os/data-quality" }
];

/** Routes deliberately not exercised, with the reason. */
const skippedRoutes = [
  {
    method: "GET",
    path: "/api/agent/runs/:id/events",
    reason: "SSE stream: keeps the connection open while the run is not terminal"
  },
  {
    method: "GET",
    path: "/api/reports/daily.pdf",
    reason: "renders through Playwright/Chromium (heavy browser side effect)"
  },
  {
    method: "GET",
    path: "/api/reports/period.pdf",
    reason: "renders through Playwright/Chromium (heavy browser side effect)"
  }
];

/** Read-only / idempotent POSTs. Everything that collects, sends or mutates
 *  domain state is intentionally left out. */
const postPlan = [
  {
    path: "/api/review-documents/search",
    note: "read-only POST (vectors + scoped filters)",
    body: {
      marketplace: "amazon.com",
      asins: ["B0SERP0002"],
      sourceType: "synthetic",
      query: "loud fan",
      mode: "keyword",
      limit: 5
    }
  },
  {
    path: "/api/rules/run",
    note: "evaluates the alert rule set for one date",
    body: { date: today }
  },
  {
    path: "/api/insight-events/review-due/evaluate",
    note: "evaluates insight events whose review is due",
    body: { date: today }
  },
  {
    path: "/api/insight-events/generate",
    note: "regenerates insight events from the seeded facts",
    body: { date: today }
  },
  {
    path: "/api/reports/daily/generate",
    note: "regenerates the daily report archive (idempotent upsert)",
    body: { date: today }
  },
  {
    path: "/api/reports/period/generate",
    note: "regenerates the weekly report archive (idempotent upsert)",
    body: { period: "weekly", endDate: today }
  },
  {
    path: "/api/collectors/task-logs/prune",
    note: "retention prune of old collect logs",
    body: {}
  },
  {
    path: "/api/collectors/screenshots/prune",
    note: "retention prune of diagnostic screenshots under the temp dir",
    body: {}
  },
  {
    path: "/api/agent-os/supervisor/plan",
    note: "pure computation (supervisor plan builder)",
    body: {
      request: "Investigate the Acme price move",
      checkedAt: new Date().toISOString(),
      dataChecks: [
        {
          source: "category_snapshot",
          ageHours: 1,
          maxAgeHours: 24,
          completeness: 0.8,
          collectionStatus: "success"
        }
      ],
      goal: null
    }
  }
];

/* ------------------------------------------------------------------ */
/* HTTP probing                                                        */
/* ------------------------------------------------------------------ */

const DB_ERROR_PATTERNS = [
  /syntax error at or near/i,
  /column .* does not exist/i,
  /relation .* does not exist/i,
  /table .* does not exist/i,
  /function .* does not exist/i,
  /operator does not exist/i,
  /invalid input syntax/i,
  /invalid byte sequence/i,
  /null value in column/i,
  /duplicate key value violates unique constraint/i,
  /violates foreign key constraint/i,
  /violates not-null constraint/i,
  /current transaction is aborted/i,
  /could not determine data type/i,
  /there is no parameter \$?\d+/i,
  /too many parameters/i,
  /cannot cast type/i,
  /ERROR:\s+\w/,
  /pg_/i
];

const STACK_PATTERN = /^\s+at\s+[\w$.<>]+\s+\(/m;

function excerpt(text, limit = 400) {
  const normalized = String(text ?? "").replace(/\s+/g, " ").trim();
  return normalized.length > limit ? `${normalized.slice(0, limit)}...` : normalized;
}

function renderPath(path, params) {
  return path.replace(/:([A-Za-z0-9_]+)/g, (_match, name) => {
    const resolver = params?.[name];
    const value = typeof resolver === "function" ? resolver() : resolver;
    if (value === undefined || value === null || value === "") {
      throw new Error(`missing value for route parameter ":${name}"`);
    }
    return encodeURIComponent(String(value));
  });
}

function renderQuery(query) {
  if (!query) return "";
  const search = new URLSearchParams();
  for (const [key, resolver] of Object.entries(query)) {
    const value = typeof resolver === "function" ? resolver() : resolver;
    if (value === undefined || value === null) continue;
    search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : "";
}

async function probe({ method, path, params, query, body, note }) {
  let url;
  try {
    url = renderPath(path, params) + renderQuery(query);
  } catch (error) {
    return {
      method,
      path,
      url: null,
      note: note ?? null,
      status: null,
      ok: false,
      outcome: "unresolved-params",
      ms: 0,
      bytes: 0,
      contentType: null,
      excerpt: error.message,
      dbError: null,
      stack: false
    };
  }

  const startedAt = performance.now();
  let response;
  try {
    response = await fetch(`${origin}${url}`, {
      method,
      headers: {
        cookie,
        accept: "application/json, text/plain, */*",
        ...(body === undefined ? {} : { "content-type": "application/json" })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(requestTimeoutMs)
    });
  } catch (error) {
    return {
      method,
      path,
      url,
      note: note ?? null,
      status: null,
      ok: false,
      outcome: "network-error",
      ms: Math.round(performance.now() - startedAt),
      bytes: 0,
      contentType: null,
      excerpt: excerpt(error?.message ?? String(error)),
      dbError: null,
      stack: false
    };
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const elapsed = Math.round(performance.now() - startedAt);
  const contentType = response.headers.get("content-type");
  const text =
    response.status >= 300 || (contentType ?? "").match(/json|text|xml/i)
      ? buffer.toString("utf8")
      : "";
  const dbError = DB_ERROR_PATTERNS.find((pattern) => pattern.test(text))?.source ?? null;
  const stack = STACK_PATTERN.test(text);
  const status = response.status;
  const successful = status >= 200 && status < 400;

  let outcome;
  if (dbError || stack) {
    /* A database-error smell (or a stack trace) is a failure whatever the status
     * code says: a handler that swallows a driver error and still answers 200 is
     * exactly the regression this probe is looking for. */
    outcome = "failure";
  } else if (successful) {
    outcome = "ok";
  } else if (status === 404) {
    outcome = "absent";
  } else if (status === 409 && /not found|disabled|not configured|not available/i.test(text)) {
    outcome = "absent";
  } else if (status === 503 && /SP-API connector is disabled/i.test(text)) {
    outcome = "absent";
  } else {
    outcome = "failure";
  }

  return {
    method,
    path,
    url,
    note: note ?? null,
    status,
    ok: successful,
    outcome,
    ms: elapsed,
    bytes: buffer.byteLength,
    contentType: contentType ?? null,
    excerpt: successful && !dbError ? "" : excerpt(text),
    dbError,
    stack
  };
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

let storeHandle;
let store;
let apiModule;
let exitCode = 0;
let origin;
let cookie = "";
const results = [];
let routeCount = 0;
/* Filled in from the live Express route table inside the try block, reported
 * from the finally block. */
let unplannedGetPaths = [];
let stalePlanPaths = [];

try {
  const { openServiceStore } = await import(distModule("store/service-store.js"));
  storeHandle = openServiceStore();
  store = storeHandle.store;

  for (const { name, run } of seeds) {
    try {
      await run();
      seedResults.push({ name, ok: true });
    } catch (error) {
      seedResults.push({ name, ok: false, error: error?.message ?? String(error) });
    }
  }

  apiModule = await import(distModule("index.js"));
  const server = apiModule.startServer(true);
  if (!server.listening) await once(server, "listening");
  origin = `http://127.0.0.1:${server.address().port}`;

  const login = await fetch(`${origin}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: adminPassword })
  });
  if (login.status !== 200) {
    throw new Error(`admin login failed: ${login.status} ${excerpt(await login.text())}`);
  }
  cookie = login.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
  if (!cookie) throw new Error("login response did not set a session cookie");

  const app =
    server.listeners("request")[0] ??
    (await import(distModule("server.js"))).createApiApp(store, { webDistPath: tempDirectory });
  const router = app._router ?? app.router;
  const discovered = [];
  for (const layer of router?.stack ?? []) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      discovered.push({ method: method.toUpperCase(), path: layer.route.path });
    }
  }
  const discoveredGetPaths = new Set(
    discovered.filter((route) => route.method === "GET").map((route) => route.path)
  );
  const plannedGetPaths = new Set(routePlan.map((entry) => entry.path));
  unplannedGetPaths = [...discoveredGetPaths].filter((path) => !plannedGetPaths.has(path));
  stalePlanPaths = [...plannedGetPaths].filter((path) => !discoveredGetPaths.has(path));
  const skippedPaths = new Set(skippedRoutes.map((entry) => entry.path));

  /* GET routes first so the seeds are the only input, then the safe POSTs. */
  for (const entry of routePlan) {
    if (skippedPaths.has(entry.path)) continue;
    results.push(await probe({ method: "GET", ...entry }));
  }
  for (const path of unplannedGetPaths) {
    if (skippedPaths.has(path)) continue;
    results.push(await probe({ method: "GET", path, note: "unplanned route discovered from the app" }));
  }
  for (const entry of postPlan) {
    results.push(await probe({ method: "POST", ...entry }));
  }

  routeCount = results.length;
} catch (error) {
  const message = error?.message ?? String(error);
  const unreachable =
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|password authentication failed|database .* does not exist/i.test(
      message
    );
  results.push({
    method: "SETUP",
    path: "<probe bootstrap>",
    url: null,
    note: null,
    status: null,
    ok: false,
    outcome: "setup-error",
    ms: 0,
    bytes: 0,
    contentType: null,
    excerpt: unreachable
      ? `PostgreSQL is not reachable at ${databaseUrl.replace(
          /:\/\/[^@]+@/,
          "://<credentials>@"
        )} (${message}). Start the verification server or point DATABASE_URL at a running instance.`
      : error?.stack ?? message,
    dbError: null,
    stack: true
  });
} finally {
  const failures = results.filter(
    (result) => result.outcome !== "ok" && result.outcome !== "absent"
  );
  const absent = results.filter((result) => result.outcome === "absent");
  const okResults = results.filter((result) => result.outcome === "ok");
  const slowest = [...results]
    .sort((left, right) => right.ms - left.ms)
    .slice(0, 10)
    .map(({ method, path, status, ms, bytes }) => ({ method, path, status, ms, bytes }));
  const failedSeeds = seedResults.filter((result) => !result.ok);
  if (failures.length > 0 || failedSeeds.length > 0 || (strict && absent.length > 0)) exitCode = 1;

  /* -------------------- console report -------------------- */
  const rows = [...results].sort((left, right) =>
    `${left.method} ${left.path}`.localeCompare(`${right.method} ${right.path}`)
  );
  const statusLabel = (result) =>
    result.status === null ? "ERR " : String(result.status).padEnd(4);
  console.log("");
  console.log(`PostgreSQL route coverage - schema ${schema}`);
  console.log(`connection: ${databaseUrl.replace(/:\/\/[^@]+@/, "://<credentials>@")}`);
  console.log("");
  console.log(
    `  ${"STATUS".padEnd(6)}${"METHOD".padEnd(6)}${"MS".padStart(7)}  ${"BYTES".padStart(8)}  ROUTE`
  );
  for (const result of rows) {
    const marker =
      result.outcome === "ok"
        ? " "
        : result.outcome === "absent"
          ? "~"
          : "!";
    console.log(
      `${marker} ${statusLabel(result)} ${result.method.padEnd(6)}${String(result.ms).padStart(7)}  ${String(
        result.bytes
      ).padStart(8)}  ${result.url ?? result.path}`
    );
  }

  console.log("");
  console.log(`Seeded fixtures: ${seedResults.length - failedSeeds.length}/${seedResults.length}`);
  for (const result of failedSeeds) {
    console.log(`  ! seed "${result.name}" failed: ${excerpt(result.error, 300)}`);
  }

  console.log("");
  console.log(`Exercised: ${routeCount} routes  passed: ${okResults.length}  failed: ${failures.length}` +
    `  resource-absent: ${absent.length}`);
  if (skippedRoutes.length > 0) {
    console.log(`Skipped (by design): ${skippedRoutes.length}`);
    for (const skipped of skippedRoutes) {
      console.log(`  - ${skipped.method} ${skipped.path} - ${skipped.reason}`);
    }
  }
  if (unplannedGetPaths.length > 0) {
    console.log(`Unplanned GET routes discovered and probed: ${unplannedGetPaths.length}`);
    for (const path of unplannedGetPaths) console.log(`  - ${path}`);
  }
  if (stalePlanPaths.length > 0) {
    console.log(`Planned GET routes no longer registered: ${stalePlanPaths.length}`);
    for (const path of stalePlanPaths) console.log(`  - ${path}`);
  }

  if (absent.length > 0) {
    console.log("");
    console.log("Resource-absent responses (route reached the store, nothing found):");
    for (const result of absent) {
      console.log(`  ~ ${result.status} ${result.method} ${result.url}: ${excerpt(result.excerpt, 200)}`);
    }
  }

  if (failures.length > 0) {
    console.log("");
    console.log("FAILURES");
    for (const result of failures) {
      console.log(`  ! ${result.status ?? "ERR"} ${result.method} ${result.url ?? result.path}`);
      if (result.dbError) console.log(`      database-error-pattern: ${result.dbError}`);
      if (result.stack) console.log("      response contains a stack trace");
      console.log(`      body: ${excerpt(result.excerpt, 700)}`);
    }
  }

  console.log("");
  console.log("10 slowest routes:");
  for (const slow of slowest) {
    console.log(
      `  ${String(slow.ms).padStart(7)} ms  ${String(slow.bytes).padStart(9)} B  ${slow.status ?? "ERR"}  ${slow.path}`
    );
  }

  /* -------------------- JSON report -------------------- */
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(
    reportPath,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        database: {
          url: databaseUrl.replace(/:\/\/[^@]+@/, "://<credentials>@"),
          schema,
          schemaRetained: keepSchema
        },
        server: { origin, node: process.version },
        summary: {
          routesDiscovered: routeCount,
          passed: okResults.length,
          failed: failures.length,
          resourceAbsent: absent.length,
          skipped: skippedRoutes.length,
          seedsTotal: seedResults.length,
          seedsFailed: failedSeeds.length,
          strict,
          exitCode
        },
        seedResults,
        skippedRoutes,
        unplannedGetPaths,
        stalePlanPaths,
        failures: failures.map((result) => ({
          method: result.method,
          path: result.path,
          url: result.url,
          status: result.status,
          ms: result.ms,
          bodyExcerpt: result.excerpt,
          databaseErrorPattern: result.dbError,
          stackTrace: result.stack
        })),
        resourceAbsent: absent.map((result) => ({
          method: result.method,
          path: result.path,
          url: result.url,
          status: result.status,
          bodyExcerpt: result.excerpt
        })),
        slowest,
        routes: results
      },
      null,
      1
    )}\n`
  );
  console.log("");
  console.log(`Report written to ${reportPath}`);

  /* -------------------- teardown -------------------- */
  await apiModule?.stopServer().catch(() => undefined);
  if (storeHandle) {
    try {
      if (!keepSchema) storeHandle.db.exec(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      storeHandle.close();
    }
  }
  process.chdir(originalCwd);
  rmSync(tempDirectory, { recursive: true, force: true });
}

process.exitCode = exitCode;
