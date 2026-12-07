import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApiApp } from "../server.js";
import { createStore, initSchema } from "../store.js";

/**
 * The pool list is the largest response the web app pulls (2.2 MB on the real
 * dataset). These tests pin the projection: fields the pool views never read
 * must stay out of the body, every field they do read must survive, and the
 * detail/link endpoints must keep the full row.
 */
const OMITTED_FIELDS = [
  "orgId",
  "firstSeenKeyword",
  "lastSeenDate",
  "bestRank",
  "latestBsrText",
  "latestBestsellerRanks",
  "firstSeenSource",
  "latestProductUrl",
  "createdAt",
  "updatedAt",
] as const;

describe("competitor list payload projection", () => {
  it("drops only the fields the pool view never reads", async () => {
    const { api, db, store, orgId } = await setupAuthenticatedApi();
    store.createManualCompetitor(
      {
        asin: "B0POOL0001",
        marketplace: "amazon.com",
        title: "Countertop ice maker, 26 lbs",
        brand: "Acme",
      },
      orgId,
    );
    // Fill the trimmed columns with recognisable values so a leak is obvious.
    db.prepare(
      `UPDATE amazon_competitor_pool SET
         latest_product_url = ?,
         latest_bestseller_ranks_json = ?,
         latest_bsr_text = ?,
         first_seen_keyword = ?,
         first_seen_source = ?,
         best_rank = ?,
         last_seen_date = ?,
         created_at = ?,
         updated_at = ?,
         rating_distribution_json = ?,
         seller_text = ?,
         availability_text = ?,
         competitor_reasons_json = ?
       WHERE org_id = ? AND asin = ?`,
    ).run(
      "https://www.amazon.com/Countertop-Ice-Maker/dp/B0POOL0001/ref=sr_1_3?psc=1",
      JSON.stringify([{ rank: 12, category: "Ice Makers", url: "https://www.amazon.com/gp/bestsellers/appliances/2399939011" }]),
      "#12 in Ice Makers",
      "countertop ice maker",
      "keyword:countertop ice maker",
      5,
      "2026-12-05",
      "2026-01-01T00:00:00.000Z",
      "2026-12-05T08:00:00.000Z",
      JSON.stringify({ fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 }),
      "Sold by Acme and Fulfilled by Amazon.",
      "In Stock",
      JSON.stringify(["价格活动"]),
      orgId,
      "B0POOL0001",
    );

    const listed = await api.get("/api/competitors").expect(200);
    expect(listed.body).toHaveLength(1);
    const item = listed.body[0] as Record<string, unknown>;

    for (const field of OMITTED_FIELDS) {
      expect(item).not.toHaveProperty(field);
    }

    // Everything the pool table / drawer / KPI cards read must still be there.
    expect(item).toMatchObject({
      asin: "B0POOL0001",
      marketplace: "amazon.com",
      title: "Countertop ice maker, 26 lbs",
      brand: "Acme",
      firstSeenDate: expect.any(String),
      appearKeywordCount: expect.any(Number),
      sourceType: "manual",
      status: "active",
      competitorTier: expect.any(String),
      competitorReasons: ["价格活动"],
      isKeyCompetitor: false,
      // The BSR rank is still derived from the bestseller-rank array even
      // though the array itself is no longer shipped.
      latestBsrRank: 12,
      latestBsrCategory: "Ice Makers",
      ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 },
      sellerText: "Sold by Acme and Fulfilled by Amazon.",
      availabilityText: "In Stock",
    });
    expect(item).not.toHaveProperty("latestProductUrl");
  });

  it("ships detail-page facts only for rows that actually have them", async () => {
    const { api, db, store, orgId } = await setupAuthenticatedApi();
    for (const asin of ["B0POOLD001", "B0POOLD002"]) {
      store.createManualCompetitor(
        { asin, marketplace: "amazon.com", title: `Detail row ${asin}`, brand: "Acme" },
        orgId,
      );
    }
    // Only the first row had its detail page read. 0 is a real answer, NULL is not.
    db.prepare(
      `UPDATE amazon_competitor_pool SET
         has_aplus_content = 1,
         has_video = 0,
         has_brand_story = 1,
         date_first_available = '2026-05-26'
       WHERE org_id = ? AND asin = ?`,
    ).run(orgId, "B0POOLD001");

    const listed = await api.get("/api/competitors").expect(200);
    const byAsin = new Map(
      (listed.body as Array<Record<string, unknown>>).map((item) => [item.asin as string, item]),
    );

    // The drawer reads these for its A+/video/brand-story chips and the pool
    // table renders the "新品 · 上架 N 天" badge from the date.
    expect(byAsin.get("B0POOLD001")).toMatchObject({
      hasAplusContent: true,
      hasVideo: false,
      hasBrandStory: true,
      dateFirstAvailable: "2026-05-26",
    });
    // Unknown stays unknown instead of being shipped as four nulls per row: at
    // 1285 rows that would add ~110 KB of body for no information.
    const unknownRow = byAsin.get("B0POOLD002") as Record<string, unknown>;
    expect(unknownRow).not.toHaveProperty("hasAplusContent");
    expect(unknownRow).not.toHaveProperty("hasVideo");
    expect(unknownRow).not.toHaveProperty("hasBrandStory");
    expect(unknownRow).not.toHaveProperty("dateFirstAvailable");

    // The full row (detail endpoint) keeps the explicit nulls for the drawer.
    const id = (byAsin.get("B0POOLD002") as { id: number }).id;
    const detail = await api.get(`/api/competitors/${id}`).expect(200);
    expect(detail.body).toMatchObject({
      hasAplusContent: null,
      hasVideo: null,
      hasBrandStory: null,
      dateFirstAvailable: null,
    });

    const listBytes = Buffer.byteLength(JSON.stringify(listed.body));
    const fullBytes = Buffer.byteLength(JSON.stringify(store.listCompetitors({ orgId })));
    expect(listBytes).toBeLessThan(fullBytes + 2_000);
  });

  it("shrinks the body and keeps the detail + link endpoints complete", async () => {
    const { api, store, orgId } = await setupAuthenticatedApi();
    for (const asin of ["B0POOLS001", "B0POOLS002", "B0POOLS003"]) {
      store.createManualCompetitor(
        { asin, marketplace: "amazon.com", title: `Pool row ${asin}`, brand: "Acme" },
        orgId,
      );
    }

    const listed = await api.get("/api/competitors").expect(200);
    const listBytes = Buffer.byteLength(JSON.stringify(listed.body));
    const fullBytes = Buffer.byteLength(JSON.stringify(store.listCompetitors({ orgId })));
    expect(listBytes).toBeLessThan(fullBytes);

    const id = (listed.body[0] as { id: number }).id;
    // The drawer loads the unmapped row, so the trimmed fields must survive here.
    const detail = await api.get(`/api/competitors/${id}`).expect(200);
    expect(detail.body).toMatchObject({
      orgId,
      latestProductUrl: "https://amazon.com/dp/B0POOLS001",
      latestBestsellerRanks: [],
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });

    // "Open on Amazon" server-side resolution still reads latest_product_url.
    const link = await api.get("/api/competitors/B0POOLS001/link").expect(200);
    expect(link.body).toMatchObject({
      asin: "B0POOLS001",
      marketplace: "amazon.com",
      url: "https://amazon.com/dp/B0POOLS001",
    });
  });
});

async function setupAuthenticatedApi() {
  const db = new DatabaseSync(":memory:");
  initSchema(db);
  const store = createStore(db);
  const organization = store.createOrganization({ name: "Pool payload org" });
  store.createUser({
    orgId: organization.id,
    username: "pool-operator",
    password: "password-1234",
    role: "operator",
  });
  const api = request.agent(createApiApp(store));
  await api
    .post("/api/auth/login")
    .send({ username: "pool-operator", password: "password-1234" })
    .expect(200);
  return { api, db, store, orgId: organization.id };
}
