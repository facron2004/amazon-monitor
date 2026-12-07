import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { buildDailyReportVocSection, buildThemeComparisonLines } from "./report-voc-section.js";
import { createStore, initSchema } from "./store.js";

const comparison = (
  gaps: Array<{ label: string; ownCount: number; competitorCount: number }>,
  advantages: Array<{ label: string; ownCount: number; competitorCount: number }> = []
) => ({
  gaps: gaps.map((gap) => ({ theme: gap.label, ...gap })),
  advantages: advantages.map((gap) => ({ theme: gap.label, ...gap }))
});

describe("buildThemeComparisonLines", () => {
  it("renders both conclusions with counts", () => {
    const lines = buildThemeComparisonLines(
      comparison([{ label: "漏水", ownCount: 1, competitorCount: 5 }], [
        { label: "噪音", ownCount: 4, competitorCount: 0 }
      ])
    );
    expect(lines).toContain("### 我方对比");
    expect(lines).toContain("竞品问题更集中：漏水 ×5（我方 1）");
    expect(lines).toContain("我方问题更集中：噪音 ×4（竞品 0）");
  });

  it("says so explicitly when nothing is actionable", () => {
    expect(buildThemeComparisonLines(comparison([], []))).toContain("暂无可执行结论");
  });
});

describe("buildDailyReportVocSection", () => {
  it("combines competitor themes with our own comparison", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    try {
      const store = createStore(db);
      const product = store.createProduct({
        orgId: 1,
        marketplace: "amazon.com",
        sku: "SKU-OWN-1",
        asin: "B0OWN00001",
        title: "Our Ice Maker"
      });
      store.upsertProductReview({
        productId: product.id,
        reviewDate: "2026-11-28",
        rating: 2,
        title: "Noisy",
        body: "The compressor is very loud"
      });
      store.upsertProductReview({
        productId: product.id,
        reviewDate: "2026-11-27",
        rating: 1,
        title: "Too loud",
        body: "Way too loud for a kitchen"
      });
      store.replaceCompetitorReviewSamples({
        orgId: 1,
        marketplace: "amazon.com",
        asin: "B0COMP0001",
        snapshotDate: "2026-11-29",
        samples: [
          { reviewDate: "2026-11-28", rating: 1, title: "Leaks", body: "Water leaks everywhere" },
          { reviewDate: "2026-11-27", rating: 2, title: "Leaking again", body: "Still leaking after a week" }
        ]
      });

      expect(store.listCompetitorReviewThemeSamples(1, ["B0COMP0001"], "2026-11-27", 1)).toEqual([
        { asin: "B0COMP0001", title: "Leaks", body: "Water leaks everywhere", rating: 1 }
      ]);
      expect(store.listCompetitorReviewThemeSamples(1, [], "2026-11-27", 1)).toEqual([]);
      expect(store.listProductReviewThemeSamples(1, "2026-11-27", 1)).toEqual([
        { title: "Noisy", body: "The compressor is very loud", rating: 2 }
      ]);

      const section = buildDailyReportVocSection(store, {
        orgId: 1,
        asins: ["B0COMP0001", "B0UNRELATED"],
        date: "2026-12-01"
      });

      expect(section).toContain("## 竞品口碑（近期评论）");
      expect(section).toContain("覆盖竞品 ASIN：1 个 · 评论样本：2 条");
      expect(section).toContain("漏水：2 条提及（差评 2 条）");
      expect(section).toContain("### 我方对比");
      expect(section).toContain("竞品问题更集中：漏水 ×2（我方 0）");
      expect(section).toContain("我方问题更集中：噪音 ×2（竞品 0）");
    } finally {
      db.close();
    }
  });

  it("returns nothing when no competitor reviews were collected", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    try {
      const store = createStore(db);
      expect(buildDailyReportVocSection(store, { orgId: 1, asins: ["B0MISSING1"], date: "2026-12-01" })).toBe("");
      expect(buildDailyReportVocSection(store, { orgId: 1, asins: [], date: "2026-12-01" })).toBe("");
    } finally {
      db.close();
    }
  });
});
