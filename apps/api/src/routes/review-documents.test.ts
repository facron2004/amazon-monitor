import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createStore, initSchema } from "../store.js";
import { createApiApp } from "../server.js";
import { buildReviewEvidenceEnvelope } from "../services/review-evidence-envelope.js";

describe("Review document HTTP import/search/archive", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  let app: ReturnType<typeof createApiApp>;
  let cookie: string;
  const scope = { marketplace: "amazon.com", asins: ["B0SYNTH001"], sourceType: "synthetic", query: "leaking" };
  const row = { marketplace: "amazon.com", asin: "B0SYNTH001", externalId: "fixture-1", documentType: "review", rating: 1,
    reviewedAt: "2026-11-01", title: "Leaking lid", content: "The lid leaks in normal use." };
  const body = { format: "json", sourceType: "synthetic", sourceReference: "unit-test-synthetic", documents: [row] };
  beforeEach(async () => {
    db = new DatabaseSync(":memory:"); initSchema(db); store = createStore(db); app = createApiApp(store);
    const login = await request(app).post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    cookie = login.headers["set-cookie"][0] as string;
  });
  afterEach(() => db.close());
  it("imports JSON and CSV with provenance and deduplication and isolates the default source", async () => {
    const post = () => request(app).post("/api/review-documents/import").set("Cookie", cookie);
    expect((await post().send(body).expect(201)).body).toMatchObject({ inserted: 1, updated: 0 });
    expect((await post().send(body).expect(201)).body).toMatchObject({ inserted: 0, updated: 1 });
    const result = await request(app).post("/api/review-documents/search").set("Cookie", cookie).send(scope).expect(200);
    expect(result.body.hits[0].document.sourceType).toBe("synthetic");
    const { sourceType: _source, ...withoutSource } = scope;
    expect((await request(app).post("/api/review-documents/search").set("Cookie", cookie).send(withoutSource).expect(200)).body.hits).toEqual([]);
    await post().send({ format: "csv", sourceType: "synthetic", sourceReference: "csv-fixture",
      csv: 'marketplace,asin,externalId,reviewedAt,title,content,rating\namazon.com,B0SYNTH001,csv-1,2026-11-02,Seal,"The seal is leaking, badly.",2' }).expect(201);
    await request(app).post("/api/review-documents/rebuild-index").set("Cookie", cookie).send({}).expect(200);
    expect(store.listReviewDocuments({ orgId: 1 })).toHaveLength(2);
  });
  it("validates authorization, calendar dates, vectors, filters, malformed CSV and batch limits", async () => {
    const post = (input: unknown) => request(app).post("/api/review-documents/import").set("Cookie", cookie).send(input as object).expect(400);
    await post({ ...body, sourceType: "authorized_import" });
    await post({ ...body, documents: [{ ...row, reviewedAt: "2026-02-30" }] });
    await post({ ...body, documents: [{ ...row, embedding: { model: "test", vector: [0, 0] } }] });
    await post({ ...body, documents: Array.from({ length: 101 }, () => row) });
    await post({ format: "csv", sourceType: "synthetic", sourceReference: "csv", csv: 'externalId,content\n"unterminated' });
    await request(app).post("/api/review-documents/search").set("Cookie", cookie).send({ ...scope, from: "2026-11-04", to: "2026-11-01" }).expect(400);
    expect(store.listReviewDocuments({ orgId: 1 })).toEqual([]);
  });
  it("allows a viewer to search but denies imports and index maintenance", async () => {
    store.createUser({ orgId: 1, username: "review-viewer", password: "password-1234", role: "viewer" });
    const login = await request(app).post("/api/auth/login").send({ username: "review-viewer", password: "password-1234" }).expect(200);
    const viewer = login.headers["set-cookie"][0] as string;
    await request(app).post("/api/review-documents/search").set("Cookie", viewer).send(scope).expect(200);
    await request(app).post("/api/review-documents/import").set("Cookie", viewer).send(body).expect(403);
    await request(app).post("/api/review-documents/rebuild-index").set("Cookie", viewer).send({}).expect(403);
    await request(app).post("/api/review-documents/search").send(scope).expect(401);
  });
  it("returns immutable cited text from the run tool archive and rejects cross-organization access", async () => {
    await request(app).post("/api/review-documents/import").set("Cookie", cookie).send(body).expect(201);
    const docs = store.listReviewDocuments({ orgId: 1 });
    const envelope = buildReviewEvidenceEnvelope(docs, {});
    const session = store.createAgentSession({ orgId: 1, userId: 1, title: "Archived review" });
    const run = store.createAgentRun({ orgId: 1, userId: 1, sessionId: session.id, taskType: "investigation", input: "Review", model: "test", fallbackModel: "test" });
    const call = store.createAgentToolCall({ runId: run.id, toolName: "search_review_evidence", arguments: {} });
    store.completeAgentToolCall(call.id, { status: "completed", result: envelope });
    await request(app).post("/api/review-documents/import").set("Cookie", cookie).send({ ...body, documents: [{ ...row, content: "This content changed after the original report." }] }).expect(201);
    const reference = envelope.evidenceRefs[0]!;
    const path = `/api/agent/runs/${run.id}/evidence?${new URLSearchParams({ kind: reference.kind, id: reference.id })}`;
    expect((await request(app).get(path).set("Cookie", cookie).expect(200)).body.review.content).toBe(row.content);
    const org = store.createOrganization({ name: "Other tenant" });
    store.createUser({ orgId: org.id, username: "other-review", password: "password-1234", role: "admin" });
    const login = await request(app).post("/api/auth/login").send({ username: "other-review", password: "password-1234" }).expect(200);
    await request(app).get(path).set("Cookie", login.headers["set-cookie"][0] as string).expect(404);
  });
});
