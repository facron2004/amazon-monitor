import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";
import { clampLimit, clampOffset } from "./sql-utils.js";
import type { Store } from "./types.js";

/**
 * `clampLimit(0)` 的契约（见 `sql-utils.ts` 的注释）。
 *
 * `clampLimit` 本身只做归一化：缺省 / 非正数 / 非有限数字 → 0。
 * 「0 代表什么」由调用点决定，只有两种合法落地：
 *  ① 不限制（查询自己拼分页子句，`limit > 0` 才加 LIMIT）；
 *  ② 沿用该 list 的默认页大小（`clampLimit(x) || DEFAULT`）。
 *
 * 本文件把三条路径都钉住：0 = 不限制、0 = 默认值、以及直接绑 `LIMIT ?` 的
 * 方法（契约要求 limit ≥ 1，0 会返回空页）。
 */
describe("clampLimit / clampOffset normalisation", () => {
  it("maps missing and non-positive values to 0", () => {
    for (const value of [undefined, null, 0, -1, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(clampLimit(value)).toBe(0);
    }
    expect(clampOffset(undefined)).toBe(0);
    expect(clampOffset(null)).toBe(0);
    expect(clampOffset(-3)).toBe(0);
    expect(clampOffset(Number.NaN)).toBe(0);
  });

  it("keeps positive values and applies the upper bound", () => {
    expect(clampLimit(1)).toBe(1);
    expect(clampLimit(5000)).toBe(1000);
    expect(clampLimit(5000, 250)).toBe(250);
    expect(clampLimit(12.9)).toBe(12);
    expect(clampOffset(7.6)).toBe(7);
  });
});

describe("clampLimit(0) across the store", () => {
  let db: DatabaseSync;
  let store: Store;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
    store = createStore(db);
  });

  afterEach(() => {
    db.close();
  });

  function seedInsightEvents() {
    for (let index = 0; index < 3; index += 1) {
      store.upsertInsightEvent({
        id: `limit-event-${index}`,
        eventDate: "2026-06-11",
        asin: `B0LIMIT${index}`,
        brand: "BrandX",
        categoryId: null,
        keywordId: null,
        eventType: "PRICE_DROP",
        eventLevel: "P1",
        eventTitle: "降价",
        eventSummary: "对手降价",
        attributionTags: [],
        evidence: { marketplace: "US", evidenceItems: [] },
        scoreTotal: 60 + index,
        scoreLevel: "B",
        scoreBreakdown: { rankingScore: 0, productScore: 0, promoScore: 0, brandScore: 0, riskScore: 0, reasons: [] },
        suggestedAction: "关注",
        status: "TODO",
        reviewDueDate: index === 2 ? null : "2026-06-01",
        reviewResult: null,
        userNote: null,
      } as unknown as Parameters<Store["upsertInsightEvent"]>[0]);
    }
  }

  it("(① 不限制) insight event lists return every row for limit 0", () => {
    seedInsightEvents();
    expect(store.listInsightEvents({ date: "2026-06-11", limit: 2 })).toHaveLength(2);
    expect(store.listInsightEvents({ date: "2026-06-11", limit: 0 })).toHaveLength(3);
    // limit 0 时 offset 仍然生效（路由用 limit: 0 取全量后在内存里分页）
    expect(store.listInsightEvents({ date: "2026-06-11", limit: 0, offset: 1 })).toHaveLength(2);
    expect(store.listReviewDueEvents("2026-06-11", { limit: 0 })).toHaveLength(2);
    expect(store.listReviewDueEvents("2026-06-11", { limit: 1 })).toHaveLength(1);
  });

  it("(① 不限制) bsr change/history lists keep offset when no limit is given", () => {
    const insert = db.prepare(`INSERT INTO amazon_bsr_rank_history
      (snapshot_date, source_type, source_id, source_name, marketplace, asin, title, category, rank_no)
      VALUES (?, 'keyword_detail', NULL, 'Legacy keyword', 'amazon.com', ?, 'Fixture', 'Ice Makers', ?)`);
    for (const index of [0, 1, 2]) {
      insert.run("2026-11-29", `B0LIMITBSR${index}`, 10 + index);
      insert.run("2026-12-03", `B0LIMITBSR${index}`, index + 1);
    }

    expect(store.listBsrRankChanges({ date: "2026-12-03" })).toHaveLength(3);
    expect(store.listBsrRankChanges({ date: "2026-12-03", limit: 2 })).toHaveLength(2);
    // limit 0 / 负数 = 不限制，但 offset 必须生效（此处 1 → 剩 2 条）
    expect(store.listBsrRankChanges({ date: "2026-12-03", limit: 0 })).toHaveLength(3);
    expect(store.listBsrRankChanges({ date: "2026-12-03", limit: 0, offset: 1 })).toHaveLength(2);
    expect(store.listBsrRankChanges({ date: "2026-12-03", limit: -1, offset: 1 })).toHaveLength(2);
    expect(store.listBsrRankChanges({ date: "2026-12-03", limit: 2, offset: 1 })).toHaveLength(2);

    expect(store.listBsrRankHistory({ date: "2026-12-03" })).toHaveLength(3);
    expect(store.listBsrRankHistory({ date: "2026-12-03", limit: 0, offset: 1 })).toHaveLength(2);
  });

  it("(② 沿用默认值) job lists fall back to their page size instead of returning nothing", () => {
    for (const targetId of [1, 2, 3]) {
      store.pushJob("keyword", targetId, "2026-06-11");
    }
    expect(store.listJobs(0, 0)).toHaveLength(3);
    expect(store.listJobs(0, 0)).toEqual(store.listJobs(50, 0));
    // offset 仍然生效
    expect(store.listJobs(0, 1)).toHaveLength(2);
  });

  it("(③ 直接绑 LIMIT) product page size 0 is an empty page, which is why routes require limit >= 1", () => {
    store.createProduct({ orgId: 1, marketplace: "amazon.com", sku: "SKU-L1", asin: "B0LIMITP1", title: "L1" });
    expect(store.listProducts({ orgId: 1 })).toHaveLength(1);
    expect(store.listProducts({ orgId: 1, limit: 0 })).toHaveLength(0);
  });
});
