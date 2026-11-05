import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";
import { createApiApp } from "../server.js";
import { reviewInsightInput } from "../test-support/review-insight-fixtures.js";

describe("VOC analysis, manual correction and archived evidence HTTP", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  let app: ReturnType<typeof createApiApp>;
  let cookie: string;
  const body = { marketplace: "amazon.com", asins: ["B000TEST01"], sourceType: "synthetic", from: "2026-10-30", to: "2026-11-05" };
  beforeEach(async () => {
    db = new DatabaseSync(":memory:"); initSchema(db); store = createStore(db); app = createApiApp(store);
    const login = await request(app).post("/api/auth/login").send({ username: "admin", password: "admin123" }).expect(200);
    cookie = login.headers["set-cookie"][0] as string;
    store.importReviewDocuments(1, [reviewInsightInput()]);
  });
  afterEach(() => db.close());

  it("persists rule evidence and human revisions, and returns immutable original archives", async () => {
    const result = await request(app).post("/api/review-insights/analyze").set("Cookie", cookie).send(body).expect(200);
    const evidence = result.body.issues.find((row: { issueCode: string }) => row.issueCode === "water_leak").current.evidence[0] as { annotationId: number; documentId: number; documentContentHash: string; quote: string };
    const path = `/api/review-documents/${evidence.documentId}/annotations`;
    const correction = await request(app).post(path).set("Cookie", cookie).send({ documentContentHash: evidence.documentContentHash,
      issueCode: "water_leak", polarity: "neutral", evidenceQuote: evidence.quote }).expect(201);
    expect(correction.body).toMatchObject({ revision: 2, labelingMethod: "human", reviewedBy: 1 });
    expect((await request(app).get(path).set("Cookie", cookie).expect(200)).body).toHaveLength(1);
    expect((await request(app).get(`${path}?includeHistory=false`).set("Cookie", cookie).expect(200)).body).toHaveLength(1);
    expect((await request(app).get(`${path}?includeHistory=true&limit=1&offset=1`).set("Cookie", cookie).expect(200)).body[0].id).toBe(evidence.annotationId);
    store.importReviewDocuments(1, [reviewInsightInput({ content: "This original has changed." })]);
    const archive = await request(app).get(`/api/review-annotations/${evidence.annotationId}`).set("Cookie", cookie).expect(200);
    expect(archive.body.archivedDocument.content).toContain(evidence.quote);
    await request(app).post(path).set("Cookie", cookie).send({ documentContentHash: evidence.documentContentHash,
      issueCode: "water_leak", polarity: "complaint", evidenceQuote: evidence.quote }).expect(409);
  });
  it("rejects invalid/overlapping windows, spoofed scope/model/reviewer fields and invented quotes", async () => {
    for (const patch of [{ from: "2026-02-30" }, { from: "2020-01-01" }, { orgId: 2 }, { asins: ["bad"] }, { modelId: "caller-model" },
      { comparison: { from: "2026-10-28", to: "2026-10-31" } }, { comparison: { from: "2026-10-29", to: "2026-10-23" } }]) {
      await request(app).post("/api/review-insights/analyze").set("Cookie", cookie).send({ ...body, ...patch }).expect(400);
    }
    const doc = store.listReviewDocuments({ orgId: 1 })[0]!;
    const path = `/api/review-documents/${doc.id}/annotations`;
    const label = { documentContentHash: doc.contentHash, issueCode: "water_leak", polarity: "complaint", evidenceQuote: doc.content };
    await request(app).post(path).set("Cookie", cookie).send({ ...label, reviewedBy: 999 }).expect(400);
    await request(app).post(path).set("Cookie", cookie).send({ ...label, evidenceQuote: "Invented evidence." }).expect(400);
    await request(app).get(`${path}?includeHistory=not-a-boolean`).set("Cookie", cookie).expect(400);
  });
  it("enforces sessions/write permissions and isolates document/annotation archives across tenants", async () => {
    await request(app).post("/api/review-insights/analyze").send(body).expect(401);
    store.createUser({ orgId: 1, username: "voc-viewer", password: "password-1234", role: "viewer" });
    const viewerLogin = await request(app).post("/api/auth/login").send({ username: "voc-viewer", password: "password-1234" }).expect(200);
    const viewer = viewerLogin.headers["set-cookie"][0] as string;
    await request(app).post("/api/review-insights/analyze").set("Cookie", viewer).send(body).expect(403);
    const result = await request(app).post("/api/review-insights/analyze").set("Cookie", cookie).send(body).expect(200);
    const evidence = result.body.issues[0].current.evidence[0] as { annotationId: number; documentId: number };
    await request(app).get(`/api/review-annotations/${evidence.annotationId}`).set("Cookie", viewer).expect(200);
    const org = store.createOrganization({ name: "Other HTTP tenant" });
    store.createUser({ orgId: org.id, username: "other-voc", password: "password-1234", role: "admin" });
    const login = await request(app).post("/api/auth/login").send({ username: "other-voc", password: "password-1234" }).expect(200);
    const other = login.headers["set-cookie"][0] as string;
    await request(app).get(`/api/review-annotations/${evidence.annotationId}`).set("Cookie", other).expect(404);
    await request(app).get(`/api/review-documents/${evidence.documentId}/annotations`).set("Cookie", other).expect(404);
    const isolated = await request(app).post("/api/review-insights/analyze").set("Cookie", other).send(body).expect(200);
    expect(isolated.body.analysisStatus).toBe("insufficient_evidence");
  });
});
