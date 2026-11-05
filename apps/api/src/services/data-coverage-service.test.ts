import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataCoverageFilter, ReviewDocumentInput } from "@amazon-monitor/shared";
import { createStore, initSchema } from "../store.js";
import { createDataCoverageStore } from "../store/data-coverage-store.js";
import { assessIndexFreshness, buildDataCoverageReport } from "./data-coverage-service.js";
import { buildReviewEvidenceEnvelope } from "./review-evidence-envelope.js";

const filter: DataCoverageFilter = { orgId: 1, marketplace: "amazon.com", from: "2026-10-30", to: "2026-11-05", reviewSourceType: "synthetic" };
const document = (patch: Partial<ReviewDocumentInput> = {}): ReviewDocumentInput => ({
  marketplace: "amazon.com", asin: "B000TEST01", documentType: "review", externalId: "synthetic-1", rating: 1,
  reviewedAt: "2026-11-02", title: "Synthetic leaking lid", content: "Synthetic fixture: the lid leaks.", sourceType: "synthetic",
  sourceReference: "synthetic-unit-test", authorizationReference: null, embedding: null, ...patch,
});

describe("primary data coverage and event-time boundaries", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  const report = (patch: Partial<DataCoverageFilter> = {}) => buildDataCoverageReport(store, { ...filter, ...patch });
  beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-05T08:00:00.000Z"));
    db = new DatabaseSync(":memory:"); initSchema(db); store = createStore(db);
  });
  afterEach(() => { db.close(); vi.useRealTimers(); });

  it("keeps empty source coverage blocked/unknown without inventing zero complaint rates", () => {
    const result = report();
    expect(result.reviewReadiness).toBe("BLOCKED");
    expect(result.totals).toEqual(expect.arrayContaining([
      expect.objectContaining({ dataset: "review", status: "blocked", recordCount: 0, latestImportedAt: null }),
      expect.objectContaining({ dataset: "keyword_snapshot", status: "unknown", recordCount: 0 }),
    ]));
    expect(result.groups).toEqual([]); expect(result.collections).toEqual([]);
    expect(result.dataGaps.join(" ")).toContain("不表示投诉为零");
  });

  it("does not count old reviews imported today as recent events, even with a fresh index", () => {
    store.importReviewDocuments(1, [document({ reviewedAt: "2020-01-01" })]);
    const result = report();
    expect(result.reviewReadiness).toBe("BLOCKED");
    expect(result.groups[0]).toMatchObject({ totalRecordCount: 1, recordCount: 0, firstBusinessDate: "2020-01-01", duplicateRatio: null,
      indexFreshness: { status: "fresh", latestImportedAt: "2026-11-05T08:00:00.000Z" },
      businessCoverage: { recordCount: 0, requestedDays: 7, daysWithRecords: 0, firstBusinessDate: null, status: "unknown", trend: "unknown" } });
    expect(store.listReviewDocuments({ orgId: 1, from: filter.from, to: filter.to })).toEqual([]);
    const envelope = buildReviewEvidenceEnvelope(store.listReviewDocuments({ orgId: 1 }), {}, [], 24, { from: "2020-01-01", to: "2020-01-01" });
    expect(envelope.indexFreshness?.status).toBe("fresh");
    expect(envelope.businessCoverage).toMatchObject({ firstBusinessDate: "2020-01-01", completeness: "unknown", trend: "unknown" });
    expect(envelope.evidenceRecords?.[0]?.date).toBe("2020-01-01");
  });

  it("separates Review/QA and tenant/site/ASIN/source, and deduplicates content within each source", () => {
    const other = store.createOrganization({ name: "Other synthetic tenant" });
    store.importReviewDocuments(1, [document(), document({ externalId: "duplicate-copy" }), document({ documentType: "qa", rating: null }),
      document({ marketplace: "amazon.co.uk" }), document({ asin: "B000TEST02" }),
      document({ sourceType: "authorized_import", sourceReference: "test-only-license", authorizationReference: "unit-test-permission" })]);
    store.importReviewDocuments(other.id, [document()]);
    const result = report({ asins: ["B000TEST01"] });
    expect(result.reviewReadiness).toBe("SYNTHETIC_ONLY");
    expect(result.totals.find((row) => row.dataset === "review")).toMatchObject({ recordCount: 2, duplicateCount: 1 });
    expect(result.totals.find((row) => row.dataset === "qa")?.recordCount).toBe(1);
    expect(result.groups).toHaveLength(2);
    expect(result.groups.find((row) => row.dataset === "review")).toMatchObject({ duplicateRatio: 0.5,
      businessCoverage: { daysWithRecords: 1, requestedDays: 7, status: "partial", completeness: "unknown", trend: "unknown" } });
    expect(report({ asins: ["B000TEST01"], reviewSourceType: "authorized_import" }).totals.find((row) => row.dataset === "review")?.recordCount).toBe(1);
    expect(report({ orgId: other.id }).totals.find((row) => row.dataset === "review")?.recordCount).toBe(1);
    expect(report({ asins: ["B000TEST02"] }).totals.find((row) => row.dataset === "review")?.recordCount).toBe(1);
    expect(report({ marketplace: "www.amazon.co.uk", asins: ["B000TEST01"] }).groups).toHaveLength(1);
  });

  it("returns full-scope totals independently of group pagination and flags missing authorization", () => {
    store.importReviewDocuments(1, [document(), document({ asin: "B000TEST02" }), document({ sourceReference: "second-synthetic-source", externalId: "source-2" })]);
    const first = report({ limit: 1 }); const second = report({ limit: 1, offset: 1 });
    expect(first.totalGroups).toBe(3); expect(first.groups).toHaveLength(1);
    expect(first.totals).toEqual(second.totals);
    expect(first.totals.find((row) => row.dataset === "review")?.recordCount).toBe(3);
    expect(first.groups).not.toEqual(second.groups);
    store.importReviewDocuments(1, [document({ sourceType: "authorized_import", authorizationReference: "test-license" })]);
    db.prepare("UPDATE competitor_review_documents SET authorization_reference = NULL WHERE source_type = ?").run("authorized_import");
    const missing = report({ reviewSourceType: "authorized_import" });
    expect(missing.reviewReadiness).toBe("BLOCKED");
    expect(missing.totals.find((row) => row.dataset === "review")).toMatchObject({ authorizationMissingCount: 1, status: "blocked" });
  });

  it("attributes raw price/BSR snapshots to owning monitors and excludes orphan/cross-tenant records", () => {
    const other = store.createOrganization({ name: "Other snapshot tenant" });
    const keyword = Number(db.prepare("INSERT INTO amazon_keyword_monitor(org_id, keyword, marketplace) VALUES (?, ?, ?)").run(1, "ice", "amazon.com").lastInsertRowid);
    const category = Number(db.prepare("INSERT INTO amazon_bestseller_category_monitor(org_id, name, marketplace, category_url) VALUES (?, ?, ?, ?)")
      .run(other.id, "Other category", "amazon.com", "https://amazon.com/test").lastInsertRowid);
    const insert = db.prepare(`INSERT INTO amazon_keyword_serp_snapshot(keyword_id, keyword, marketplace, snapshot_date, asin, current_price, bsr_rank, review_count, data_source)
      VALUES (?, 'ice', 'amazon.com', ?, 'B000TEST01', ?, ?, 42, 'synthetic-fixture')`);
    insert.run(keyword, "2026-11-05", 199, 10); insert.run(keyword, "2020-01-01", null, null);
    insert.run(999999, "2026-11-05", 999, 99);
    db.prepare(`INSERT INTO amazon_bestseller_rank_snapshot(category_id, category_name, marketplace, snapshot_date, rank_no, asin, title)
      VALUES (?, 'Other category', 'amazon.com', '2026-11-05', 1, 'B000TEST01', 'Synthetic')`).run(category);
    const result = report();
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ keywordId: keyword, totalRecordCount: 2, recordCount: 1, priceRecordCount: 1, bsrRecordCount: 1, reviewCountRecordCount: 1 });
    expect(report({ categoryId: category }).totalGroups).toBe(0);
    expect(report({ orgId: other.id, categoryId: category }).groups[0]?.dataset).toBe("category_snapshot");
  });

  it("reports failed collection reasons/retries without exposing error text and keeps run scope explicit", () => {
    const insert = db.prepare(`INSERT INTO amazon_collect_task_log(org_id,task_type,marketplace,status,start_time,success_count,fail_count,retry_count,error_message)
      VALUES (?, 'keyword_collect', ?, ?, ?, ?, ?, ?, ?)`);
    insert.run(1, "amazon.com", "failed", "2026-11-05T07:00:00.000Z", 0, 1, 2, "Timeout at https://example.com/?token=do-not-return");
    insert.run(1, "amazon.com", "success", "2026-11-05T07:10:00.000Z", 24, 0, 0, null);
    insert.run(1, "amazon.co.uk", "failed", "2026-11-05T07:00:00.000Z", 0, 1, 0, "CAPTCHA");
    insert.run(2, "amazon.com", "failed", "2026-11-05T07:00:00.000Z", 0, 1, 0, "Other tenant");
    insert.run(1, "amazon.com", "failed", "2020-01-01T00:00:00.000Z", 0, 1, 0, "Old failure");
    const keyword = Number(db.prepare("INSERT INTO amazon_keyword_monitor(org_id, keyword, marketplace) VALUES (1, 'ice', 'amazon.com')").run().lastInsertRowid);
    store.pushJob("keyword", keyword, "2020-01-01", 1);
    const result = report({ asins: ["B000TEST99"] });
    expect(result.collectionScope).toBe("organization_marketplace_run_time");
    expect(result.collections).toHaveLength(2);
    expect(result.collections).toContainEqual(expect.objectContaining({ status: "failed", attemptCount: 1, retryCount: 2, failureReason: "timeout" }));
    expect(result.jobs[0]).toMatchObject({ jobCount: 1, firstBusinessDate: "2020-01-01" });
    expect(JSON.stringify(result)).not.toContain("do-not-return");
  });

  it("keeps missing, invalid and future import timestamps unknown", () => {
    for (const timestamp of [null, "invalid", "2026-11-06T00:00:00.000Z"]) {
      expect(assessIndexFreshness(timestamp, "2026-11-05T08:00:00.000Z").status).toBe("unknown");
    }
    expect(assessIndexFreshness("2026-10-01T00:00:00.000Z", "2026-11-05T08:00:00.000Z").status).toBe("stale");
  });

  it("reads an existing SQLite file through a read-only connection without migrating or changing bytes", () => {
    const directory = mkdtempSync(join(tmpdir(), "amazon-coverage-"));
    const path = join(directory, "existing.sqlite");
    try {
      store.importReviewDocuments(1, [document()]);
      db.prepare("VACUUM INTO ?").run(path);
      const before = createHash("sha256").update(readFileSync(path)).digest("hex");
      const readOnly = new DatabaseSync(path, { readOnly: true });
      try {
        const version = readOnly.prepare("PRAGMA schema_version").get();
        expect(buildDataCoverageReport(createDataCoverageStore(readOnly), filter).reviewReadiness).toBe("SYNTHETIC_ONLY");
        expect(readOnly.prepare("PRAGMA schema_version").get()).toEqual(version);
      } finally { readOnly.close(); }
      expect(createHash("sha256").update(readFileSync(path)).digest("hex")).toBe(before);
    } finally { unlinkSync(path); rmdirSync(directory); }
  });
});
