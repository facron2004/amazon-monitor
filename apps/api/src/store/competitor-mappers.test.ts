import { describe, expect, it } from "vitest";
import { mapCompetitor, type CompetitorRow } from "./competitor-mappers.js";

/**
 * `mapCompetitor` used to drop the four detail-page columns, which made the
 * workbench show "unknown" for the A+ / video / brand-story chips and left the
 * pool's "新品 / 上架时间" column empty even when the collector had written the
 * data. These tests pin the tri-state contract: 1 → true, 0 → false (read and
 * absent), NULL → null (never read).
 */
function baseRow(overrides: Partial<CompetitorRow> = {}): CompetitorRow {
  return {
    id: 7,
    org_id: 1,
    asin: "B0MAPPER01",
    marketplace: "amazon.com",
    title: "Countertop ice maker",
    brand: "Acme",
    image_url: "https://image.example/B0MAPPER01.jpg",
    first_seen_keyword: "countertop ice maker",
    first_seen_date: "2026-11-01",
    last_seen_date: "2026-12-02",
    appear_keyword_count: 3,
    best_rank: 4,
    latest_rank: 9,
    lowest_price: 79.99,
    latest_price: 89.99,
    latest_review_count: 1200,
    latest_product_url: "https://www.amazon.com/dp/B0MAPPER01",
    coupon_text: null,
    deal_badge: null,
    latest_bsr_rank: 410,
    latest_bsr_category: "Ice Makers",
    latest_bsr_text: "#410 in Ice Makers",
    latest_bestseller_ranks_json: null,
    source_type: "keyword",
    first_seen_source: "keyword:countertop ice maker",
    latest_category_name: "Appliances",
    latest_category_rank: 12,
    ice_type: "bullet",
    competitor_tier: "core",
    competitor_reasons_json: JSON.stringify(["价格活动"]),
    is_key_competitor: 1,
    status: 1,
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-12-02T00:00:00.000Z",
    ...overrides
  };
}

describe("mapCompetitor detail-page facts", () => {
  it("maps the tri-state asset flags and the listing date", () => {
    const mapped = mapCompetitor(
      baseRow({
        has_aplus_content: 1,
        has_video: 0,
        has_brand_story: 1,
        date_first_available: "2026-05-26"
      })
    );

    expect(mapped.hasAplusContent).toBe(true);
    // 0 is a real answer ("detail page read, block absent"), not "unknown".
    expect(mapped.hasVideo).toBe(false);
    expect(mapped.hasBrandStory).toBe(true);
    expect(mapped.dateFirstAvailable).toBe("2026-05-26");
  });

  it("keeps NULL as the 'never read' third state", () => {
    const mapped = mapCompetitor(
      baseRow({
        has_aplus_content: null,
        has_video: null,
        has_brand_story: null,
        date_first_available: null
      })
    );

    expect(mapped.hasAplusContent).toBeNull();
    expect(mapped.hasVideo).toBeNull();
    expect(mapped.hasBrandStory).toBeNull();
    expect(mapped.dateFirstAvailable).toBeNull();
  });

  it("treats columns missing from a partial select as 'never read'", () => {
    const sparse = baseRow();
    delete sparse.has_aplus_content;
    delete sparse.has_video;
    delete sparse.has_brand_story;
    delete sparse.date_first_available;

    const mapped = mapCompetitor(sparse);
    expect(mapped.hasAplusContent).toBeNull();
    expect(mapped.hasVideo).toBeNull();
    expect(mapped.hasBrandStory).toBeNull();
    expect(mapped.dateFirstAvailable).toBeNull();
  });
});

/**
 * 兜底 URL 必须按行内 `marketplace`（Amazon 主机）构造。旧实现硬编码美国站，
 * `amazon.de` / `amazon.co.jp` 的竞品都指向了错误的站点。
 */
describe("mapCompetitor product URL fallback", () => {
  it("keeps the stored URL untouched", () => {
    const mapped = mapCompetitor(baseRow({ latest_product_url: "https://www.amazon.de/dp/B0MAPPER01?th=1" }));
    expect(mapped.latestProductUrl).toBe("https://www.amazon.de/dp/B0MAPPER01?th=1");
  });

  it("keeps the exact US URL it produced before for amazon.com rows", () => {
    for (const marketplace of ["amazon.com", "www.amazon.com", "US"]) {
      const mapped = mapCompetitor(baseRow({ marketplace, latest_product_url: null }));
      expect(mapped.latestProductUrl).toBe("https://www.amazon.com/dp/B0MAPPER01");
    }
  });

  it("builds the URL of the row's own storefront", () => {
    expect(mapCompetitor(baseRow({ marketplace: "amazon.de", latest_product_url: null })).latestProductUrl)
      .toBe("https://www.amazon.de/dp/B0MAPPER01");
    expect(mapCompetitor(baseRow({ marketplace: "www.amazon.co.uk", latest_product_url: null })).latestProductUrl)
      .toBe("https://www.amazon.co.uk/dp/B0MAPPER01");
    expect(mapCompetitor(baseRow({ marketplace: "JP", latest_product_url: null })).latestProductUrl)
      .toBe("https://www.amazon.co.jp/dp/B0MAPPER01");
  });

  it("falls back to the US storefront for legacy non-marketplace values", () => {
    for (const marketplace of ["", "   ", "example.invalid", "m.amazon.com"]) {
      expect(mapCompetitor(baseRow({ marketplace, latest_product_url: null })).latestProductUrl)
        .toBe("https://www.amazon.com/dp/B0MAPPER01");
    }
  });
});
