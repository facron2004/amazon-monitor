import { describe, expect, it, vi } from "vitest";
import { buildAgentToolEnvelope } from "./agent-tool-envelope.js";

describe("canonical Agent evidence", () => {
  it("keeps category id=1 and keyword id=1 distinct within ASIN history", () => {
    const scope = { id: 1, asin: "B000TEST01", marketplace: "amazon.com", snapshotDate: "2026-11-04", bsrRank: 12 };
    const rows = [
      { ...scope, categoryId: 1, recordType: "category_snapshot" },
      { ...scope, keywordId: 1, recordType: "keyword_snapshot" },
    ];
    const envelope = buildAgentToolEnvelope("get_asin_history", rows, rows);
    expect(new Set(envelope.evidenceRefs.map((ref) => ref.id)).size).toBe(2);
    expect(envelope.evidenceRecords?.map((record) => record.recordType))
      .toEqual(["category_snapshot", "keyword_snapshot"]);
    expect(envelope.evidenceRecords?.[0]).toMatchObject({
      recordId: "1", marketplace: "amazon.com", asin: "B000TEST01", date: "2026-11-04", values: { bsrRank: 12 },
    });
    expect(envelope.evidenceRecords?.[0]?.values).not.toHaveProperty("id");
    expect(envelope.evidenceRecords?.[0]?.values).not.toHaveProperty("categoryId");
  });

  it("uses the same reference for the same record across different tools", () => {
    const rows = [{ id: 1, asin: "B000TEST01", categoryId: 1, marketplace: "amazon.com", snapshotDate: "2026-11-04", rank: 12 }];
    const first = buildAgentToolEnvelope("get_category_snapshot", rows, rows);
    const second = buildAgentToolEnvelope("compare_asins", rows, rows);
    expect(first.evidenceRecords).toEqual(second.evidenceRecords);
    const uk = buildAgentToolEnvelope("get_category_snapshot", rows, [{ ...rows[0], marketplace: "amazon.co.uk" }]);
    expect(uk.evidenceRefs[0]?.id).not.toBe(first.evidenceRefs[0]?.id);
  });

  it("does not use a new import timestamp to freshen old evidence or date-only end-of-day estimates", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-04T10:00:00.000Z"));
      const rows = [{ id: 1, snapshotDate: "2026-11-03", createdAt: "2026-11-04 09:59:00" }];
      expect(buildAgentToolEnvelope("get_price_history", rows, rows, 3).freshness.status).toBe("stale");
      const captured = [{ ...rows[0], snapshotDate: "2026-11-04" }];
      expect(buildAgentToolEnvelope("get_price_history", captured, captured, 3).freshness.status).toBe("fresh");
      expect(buildAgentToolEnvelope("get_price_history", captured, captured, 3).evidenceRefs[0]?.observedAt)
        .toBe("2026-11-04T09:59:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });
});
