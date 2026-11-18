import { describe, it, expect } from "vitest";
import {
  createEvaluationDatabaseFixture,
  getAllEvaluationEvidence,
  getEvaluationEvidenceById,
  searchEvaluationEvidenceByKeyword,
  getEvaluationEvidenceCorpus,
  createEvaluationToolBackend,
  SYNTHETIC_EVALUATION_EVIDENCE_RECORDS,
} from "./eval-benchmark-fixtures.js";
import { BENCHMARK_EVALUATION_DATASET } from "@amazon-monitor/shared";

describe("eval-benchmark-fixtures", () => {
  it("initializes SQLite in-memory database fixture and verifies tables", () => {
    const db = createEvaluationDatabaseFixture();
    expect(db).toBeDefined();

    // Verify master table has 35 rows
    const countRow = db.prepare("SELECT count(*) as count FROM evaluation_evidence_records").get() as { count: number };
    expect(countRow.count).toBe(35);

    // Verify FTS5 virtual table has 5 rows
    const ftsCount = db.prepare("SELECT count(*) as count FROM evaluation_review_fts").get() as { count: number };
    expect(ftsCount.count).toBe(5);
  });

  it("populates all 35 unique evidence document IDs required by BENCHMARK_EVALUATION_DATASET", () => {
    const db = createEvaluationDatabaseFixture();
    const allEvidence = getAllEvaluationEvidence(db);
    expect(allEvidence.length).toBe(35);

    const requiredIds = new Set<string>();
    for (const c of BENCHMARK_EVALUATION_DATASET) {
      for (const id of c.relevantEvidenceDocumentIds) {
        requiredIds.add(id);
      }
    }
    expect(requiredIds.size).toBe(35);

    for (const id of requiredIds) {
      const record = getEvaluationEvidenceById(db, id);
      expect(record).not.toBeNull();
      expect(record?.reference.id).toBe(id);
    }
  });

  it("returns null for non-existent document ID", () => {
    const db = createEvaluationDatabaseFixture();
    expect(getEvaluationEvidenceById(db, "non_existent_id")).toBeNull();
    expect(getEvaluationEvidenceById(undefined, "non_existent_id")).toBeNull();
  });

  it("searches text records via FTS5 and token matching", () => {
    const db = createEvaluationDatabaseFixture();

    const cupHolderHits = searchEvaluationEvidenceByKeyword(db, "cup holder", 3);
    expect(cupHolderHits.length).toBeGreaterThanOrEqual(1);
    expect(cupHolderHits.some((h) => h.reference.id === "ev1:review_document:synthetic-size-2")).toBe(true);

    const odorHits = searchEvaluationEvidenceByKeyword(db, "plastic smells", 3);
    expect(odorHits.length).toBeGreaterThanOrEqual(1);
    expect(odorHits.some((h) => h.reference.id === "ev1:review_document:synthetic-odor-2")).toBe(true);

    const strawHits = searchEvaluationEvidenceByKeyword(db, "straw clogs", 3);
    expect(strawHits.length).toBeGreaterThanOrEqual(1);
    expect(strawHits.some((h) => h.reference.id === "ev1:review_document:synthetic-straw-2")).toBe(true);

    const leakHits = searchEvaluationEvidenceByKeyword(db, "lid leaks", 3);
    expect(leakHits.length).toBeGreaterThanOrEqual(1);
    expect(leakHits.some((h) => h.reference.id === "ev1:review_document:synthetic-leak-2")).toBe(true);
  });

  it("provides complete evidence corpus for baseline models", () => {
    const corpus = getEvaluationEvidenceCorpus();
    expect(corpus.length).toBe(35);
    for (const item of corpus) {
      expect(item.id).toBeTruthy();
      expect(item.text).toBeTruthy();
    }
  });

  it("creates deterministic AgentToolBackend executing tools offline", async () => {
    const db = createEvaluationDatabaseFixture();
    const backend = createEvaluationToolBackend(db);

    const envelope = await backend.execute(
      "get_asin_history",
      { asin: "B000TEST01", marketplace: "amazon.com" },
      { orgId: 1, userId: 1, runId: 1 },
    );

    expect(envelope.data).toBeDefined();
    expect(envelope.evidenceRecords).toBeDefined();
    expect(envelope.evidenceRecords!.length).toBeGreaterThan(0);
    expect(envelope.freshness.status).toBe("fresh");
  });
});
