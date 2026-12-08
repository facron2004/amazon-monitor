import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { CollectedReview } from "@amazon-monitor/shared";
import { runCompetitorVocCollection, runCompetitorVocCollectionForTarget, selectCompetitorVocTargets } from "./competitor-voc-pipeline.js";
import type { AmazonReviewCollector, CollectedReviewPage } from "./amazon/review-collector.js";
import { runReviewVocCollectionForProduct, resetReviewCollectionCircuitBreaker } from "./review-voc-pipeline.js";
import { runCompetitorVocQueueJob } from "./worker.js";
import { createStore, initSchema } from "./store.js";

function review(overrides: Partial<CollectedReview> = {}): CollectedReview {
  return {
    externalReviewId: null,
    rating: 2,
    title: "Leaks after a week",
    body: "Ice melts too fast and the tray leaks.",
    reviewDate: "2026-11-28",
    reviewerName: "Alex",
    variant: "12 inch",
    verifiedPurchase: true,
    helpfulVotes: 3,
    ...overrides
  };
}

class FakeReviewCollector implements AmazonReviewCollector {
  public readonly collected: Array<{ asin: string; marketplace: string }> = [];
  public constructor(private readonly handler: (target: { asin: string; marketplace: string }) => CollectedReviewPage[]) {}

  async collect(target: { asin: string; marketplace: string }): Promise<CollectedReviewPage[]> {
    this.collected.push({ asin: target.asin, marketplace: target.marketplace });
    return this.handler(target);
  }
}

function page(pageno: number, reviews: CollectedReview[]): CollectedReviewPage {
  return { pageNo: pageno, reviews, url: `https://example.test/reviews?page=${pageno}` };
}

function setup() {
  const db = new DatabaseSync(":memory:");
  initSchema(db);
  const store = createStore(db);
  store.createManualCompetitor(
    { asin: "B0COMP0001", marketplace: "amazon.com", title: "Acme Ice Maker", brand: "Acme" },
    1
  );
  return { db, store };
}

describe("competitor review VOC collection", () => {
  it("selects active automatic targets by tier and keyword rank with existing tie order", () => {
    const { db, store } = setup();
    try {
      db.prepare("INSERT INTO organizations(id, name) VALUES (?, ?)").run(2, "Second organization");
      const insert = db.prepare(`INSERT INTO amazon_competitor_pool
        (org_id, asin, marketplace, title, competitor_tier, latest_rank, latest_category_rank, is_key_competitor, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      insert.run(1, "CORE-SLOW", "amazon.com", "Core slow", "core", 20, 1, 1, 1);
      insert.run(1, "CORE-B", "amazon.com", "Core B", "core", 4, 8, 0, 1);
      insert.run(1, "CORE-A", "amazon.de", "Core A", "core", 4, 9, 1, 1);
      insert.run(1, "RISING", "amazon.com", "Rising", "rising", 1, 1, 1, 1);
      insert.run(1, " ", "amazon.com", "Blank ASIN", "core", 1, 1, 1, 1);
      insert.run(1, "BLANK-MARKET", "\t\u00a0", "Blank market", "core", 1, 1, 1, 1);
      insert.run(1, "IGNORED", "amazon.com", "Ignored", "core", 1, 1, 1, 0);
      insert.run(2, "OTHER-ORG", "amazon.com", "Other org", "core", 1, 1, 1, 1);

      expect(selectCompetitorVocTargets(store, 1, { limit: 4 }).map(({ asin }) => asin))
        .toEqual(["CORE-A", "CORE-B", "CORE-SLOW", "RISING"]);
      expect(selectCompetitorVocTargets(store, 1, { asins: ["RISING", "OTHER-ORG", "CORE-A"], limit: 2 })
        .map(({ asin }) => asin)).toEqual(["RISING", "CORE-A"]);
    } finally {
      db.close();
    }
  });

  it("stores parsed reviews and records the sync state + task log", async () => {
    resetReviewCollectionCircuitBreaker();
    const { db, store } = setup();
    try {
      const collector = new FakeReviewCollector(() => [
        page(1, [review(), review({ reviewDate: null, title: "date-less" })])
      ]);

      const logs = await runCompetitorVocCollection(store, "2026-12-01", { collector, organizationId: 1 });

      expect(collector.collected).toEqual([{ asin: "B0COMP0001", marketplace: "amazon.com" }]);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        taskType: "competitor_voc_collect",
        status: "success",
        successCount: 1,
        pageCount: 1
      });

      const samples = store.listCompetitorReviewSamples({ orgId: 1, asin: "B0COMP0001" });
      expect(samples).toHaveLength(1);
      expect(samples[0]).toMatchObject({
        snapshotDate: "2026-12-01",
        reviewDate: "2026-11-28",
        rating: 2,
        title: "Leaks after a week",
        verifiedPurchase: true,
        helpfulVotes: 3
      });

      const sync = store.getCompetitorReviewSyncState(1, "amazon.com", "B0COMP0001");
      expect(sync).toMatchObject({ reviewCount: 1, syncStatus: "success", blockedUntil: null });
      expect(sync?.lastSuccessAt).toBeTruthy();
    } finally {
      db.close();
    }
  });

  it("skips a target that is still within the freshness TTL", async () => {
    resetReviewCollectionCircuitBreaker();
    const { db, store } = setup();
    try {
      const collector = new FakeReviewCollector(() => [page(1, [review()])]);
      await runCompetitorVocCollection(store, "2026-12-01", { collector, organizationId: 1 });
      const second = await runCompetitorVocCollection(store, "2026-12-02", { collector, organizationId: 1 });

      expect(collector.collected).toHaveLength(1);
      expect(second).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("replaces a day's review samples atomically across batches and preserves other scopes", () => {
    const { db, store } = setup();
    try {
      const scope = { orgId: 1, marketplace: "amazon.com", asin: "B0COMP0001", snapshotDate: "2026-12-01" };
      const oldSample = { ...review({ title: "Existing review" }), reviewDate: "2026-11-28" };
      const otherScope = { ...scope, marketplace: "amazon.ca" };
      const original = store.replaceCompetitorReviewSamples({ ...scope, samples: [oldSample] });
      store.replaceCompetitorReviewSamples({ ...otherScope, samples: [oldSample] });
      const samples = Array.from({ length: 25 }, (_, index) => ({
        ...oldSample, title: `Replacement ${index}`, externalReviewId: `sample-${index}`
      }));
      db.exec(`CREATE TRIGGER reject_competitor_sample BEFORE INSERT ON amazon_competitor_review_sample
        WHEN NEW.external_review_id = 'sample-24' BEGIN SELECT RAISE(ABORT, 'rejected sample'); END`);

      expect(() => store.replaceCompetitorReviewSamples({ ...scope, samples })).toThrow("rejected sample");
      const filter = { orgId: scope.orgId, asin: scope.asin, date: scope.snapshotDate };
      expect(store.listCompetitorReviewSamples({ ...filter, marketplace: scope.marketplace })).toEqual(original);

      db.exec("DROP TRIGGER reject_competitor_sample");
      store.replaceCompetitorReviewSamples({ ...scope, samples });
      expect(store.listCompetitorReviewSamples({ ...filter, marketplace: scope.marketplace }).map(({ title }) => title))
        .toEqual(samples.map(({ title }) => title).reverse());
      expect(store.listCompetitorReviewSamples({ ...filter, marketplace: otherScope.marketplace }))
        .toEqual([expect.objectContaining({ title: oldSample.title })]);
    } finally {
      db.close();
    }
  });

  it("merges review sync patches with the current state and clears an omitted cooldown", () => {
    const { db, store } = setup();
    try {
      const key = { orgId: 1, marketplace: "amazon.com", asin: "B0COMP0001" };
      const lastSuccessAt = "2026-12-01T00:00:00.000Z";
      const lastAttemptAt = "2026-12-01T00:30:00.000Z";
      const blockedUntil = "2026-12-01T01:00:00.000Z";
      expect(store.upsertCompetitorReviewSyncState({ ...key, lastSuccessAt }))
        .toMatchObject({ reviewCount: 0, syncStatus: "success", syncError: null });
      store.upsertCompetitorReviewSyncState({ ...key, reviewCount: 10, syncStatus: "failed", syncError: "blocked", blockedUntil });
      expect(store.upsertCompetitorReviewSyncState({ ...key, lastAttemptAt, lastSuccessAt: null, syncError: null }))
        .toMatchObject({ lastAttemptAt, lastSuccessAt, reviewCount: 10, syncStatus: "failed", syncError: "blocked", blockedUntil: null });
      expect(store.upsertCompetitorReviewSyncState({ ...key, reviewCount: 0, syncStatus: "success", syncError: "" }))
        .toMatchObject({ lastAttemptAt, lastSuccessAt, reviewCount: 0, syncStatus: "success", syncError: "", blockedUntil: null });
    } finally {
      db.close();
    }
  });

  it("applies a cooldown instead of retrying when Amazon blocks the review page", async () => {
    resetReviewCollectionCircuitBreaker();
    const { db, store } = setup();
    try {
      const collector: AmazonReviewCollector = {
        async collect() {
          throw new Error('Amazon blocked review collection for "B0COMP0001" page 1');
        }
      };

      const logs = await runCompetitorVocCollectionForTarget(
        store,
        { asin: "B0COMP0001", marketplace: "amazon.com" },
        "2026-12-01",
        { collector, organizationId: 1 }
      );

      expect(logs).toMatchObject({
        taskType: "competitor_voc_collect",
        status: "failed",
        failCount: 1,
        retryable: true,
        errorCategory: "blocked"
      });
      expect(logs?.retryAfterMs).toBeGreaterThan(0);
      const sync = store.getCompetitorReviewSyncState(1, "amazon.com", "B0COMP0001");
      expect(sync?.syncStatus).toBe("failed");
      expect(sync?.blockedUntil).toBeTruthy();
      expect(new Date(sync!.blockedUntil!).getTime()).toBeGreaterThan(Date.now());

      // A second attempt during the cooldown fails fast with a retryable cooldown result
      // (including under forceRefresh: true) without touching the page.
      let attempts = 0;
      const spyCollector: AmazonReviewCollector = {
        async collect() {
          attempts += 1;
          return [page(1, [review()])];
        }
      };
      const deferred = await runCompetitorVocCollectionForTarget(
        store,
        { asin: "B0COMP0001", marketplace: "amazon.com" },
        "2026-12-01",
        { collector: spyCollector, organizationId: 1, forceRefresh: true }
      );
      expect(deferred).toMatchObject({
        taskType: "competitor_voc_collect",
        status: "failed",
        retryable: true,
        deferredByCooldown: true,
        errorCategory: "blocked"
      });
      expect(deferred?.retryAfterMs).toBeGreaterThan(0);
      expect(attempts).toBe(0);
    } finally {
      db.close();
    }
  });

  it("collects explicit ASINs only, in the requested order", async () => {
    resetReviewCollectionCircuitBreaker();
    const { db, store } = setup();
    try {
      store.createManualCompetitor(
        { asin: "B0COMP0002", marketplace: "amazon.com", title: "Other Ice Maker", brand: "Other" },
        1
      );
      const collector = new FakeReviewCollector(() => [page(1, [review()])]);

      await runCompetitorVocCollection(store, "2026-12-01", {
        collector,
        organizationId: 1,
        asins: ["B0COMP0002"]
      });

      expect(collector.collected.map((item) => item.asin)).toEqual(["B0COMP0002"]);
      expect(store.listCompetitorReviewSamples({ orgId: 1, asin: "B0COMP0001" })).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});

describe("competitor review queue job", () => {
  it("completes a fresh target with a zero-count log instead of failing", async () => {
    resetReviewCollectionCircuitBreaker();
    const { db, store } = setup();
    try {
      const competitor = store.listCompetitors({ orgId: 1 })[0];
      store.upsertCompetitorReviewSyncState({
        orgId: 1,
        marketplace: competitor.marketplace,
        asin: competitor.asin,
        lastSuccessAt: new Date().toISOString(),
        reviewCount: 3
      });
      store.pushJob("competitor_voc", competitor.id, "2026-12-02", 1);
      const claimed = store.claimNextJob("worker-test", 60_000);
      expect(claimed).toBeTruthy();

      const log = await runCompetitorVocQueueJob(store, claimed!);

      expect(log).toMatchObject({
        taskType: "competitor_voc_collect",
        status: "success",
        successCount: 0,
        errorMessage: expect.stringContaining("skipped")
      });
      expect(store.listCompetitorReviewSamples({ orgId: 1, asin: competitor.asin })).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("returns a failed retryable result instead of completing when a queue job hits cooldown or open breaker", async () => {
    resetReviewCollectionCircuitBreaker();
    process.env.AMAZON_REVIEW_BREAKER_THRESHOLD = "2";
    const { db, store } = setup();
    try {
      const competitor = store.listCompetitors({ orgId: 1 })[0];
      store.upsertCompetitorReviewSyncState({
        orgId: 1,
        marketplace: competitor.marketplace,
        asin: competitor.asin,
        syncStatus: "failed",
        syncError: "Amazon blocked review collection",
        blockedUntil: new Date(Date.now() + 120_000).toISOString()
      });
      store.pushJob("competitor_voc", competitor.id, "2026-12-02", 1, { forceRefresh: true });
      const claimed = store.claimNextJob("worker-test", 60_000)!;

      const cooldownResult = await runCompetitorVocQueueJob(store, claimed);
      expect(cooldownResult).toMatchObject({
        taskType: "competitor_voc_collect",
        status: "failed",
        retryable: true,
        deferredByCooldown: true
      });
      expect(cooldownResult.retryAfterMs).toBeGreaterThan(0);

      // Even when process-wide breaker trips across review_voc, competitor queue jobs defer cleanly.
      const product = store.createProduct({
        orgId: 1,
        marketplace: "amazon.com",
        sku: "SKU-BREAKER-SHARE",
        asin: "B0SHAREBRK1",
        title: "Shared breaker test",
        status: "active"
      });
      await runReviewVocCollectionForProduct(store, product.id, "2026-12-02", {
        organizationId: 1,
        collector: {
          async collect() {
            throw new Error("Amazon blocked review collection for B0SHAREBRK1 page 1");
          }
        }
      });
      await runReviewVocCollectionForProduct(store, product.id, "2026-12-02", {
        organizationId: 1,
        ignoreCooldown: true,
        collector: {
          async collect() {
            throw new Error("Amazon blocked review collection for B0SHAREBRK1 page 1");
          }
        }
      });
      const secondCompetitor = store.createManualCompetitor(
        { asin: "B0COMPBRK2", marketplace: "amazon.com", title: "Breaker Competitor", brand: "Brand" },
        1
      );
      store.pushJob("competitor_voc", secondCompetitor.id, "2026-12-02", 1, { forceRefresh: true });
      const secondClaim = store.claimNextJob("worker-test", 60_000)!;
      const breakerResult = await runCompetitorVocQueueJob(store, secondClaim);
      expect(breakerResult).toMatchObject({
        status: "failed",
        retryable: true,
        deferredByCooldown: true
      });
      expect(breakerResult.retryAfterMs).toBeGreaterThan(0);
    } finally {
      delete process.env.AMAZON_REVIEW_BREAKER_THRESHOLD;
      resetReviewCollectionCircuitBreaker();
      db.close();
    }
  });

  it("rejects a job whose competitor was deleted", async () => {
    resetReviewCollectionCircuitBreaker();
    const { db, store } = setup();
    try {
      store.pushJob("competitor_voc", 9999, "2026-12-02", 1);
      const claimed = store.claimNextJob("worker-test", 60_000);
      await expect(runCompetitorVocQueueJob(store, claimed!)).rejects.toThrow("not found");
    } finally {
      db.close();
    }
  });
});

describe("competitor review sample queries", () => {
  it("filters collected samples by an ASIN list", () => {
    const { db, store } = setup();
    try {
      for (const asin of ["B0FILTER001", "B0FILTER002"]) {
        store.replaceCompetitorReviewSamples({
          orgId: 1,
          marketplace: "amazon.com",
          asin,
          snapshotDate: "2026-12-01",
          samples: [{ reviewDate: "2026-11-30", rating: 1, title: asin, body: "leaks" }]
        });
      }
      expect(store.listCompetitorReviewSamples({ orgId: 1, asins: ["B0FILTER001"] }).map((item) => item.asin)).toEqual([
        "B0FILTER001"
      ]);
      expect(store.listCompetitorReviewSamples({ orgId: 1, asins: [] })).toHaveLength(2);
    } finally {
      db.close();
    }
  });
});
