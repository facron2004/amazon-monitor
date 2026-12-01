import { describe, expect, it } from "vitest";
import { detailCooldownLabel, detailRetryFailureLabel, recentlyRecoveredStates } from "./detail-retry";

const NOW = new Date("2026-12-02T10:00:00.000Z").getTime();

describe("detail retry labels", () => {
  it("describes the remaining cooldown in hours or minutes", () => {
    expect(detailCooldownLabel({ nextRetryAt: new Date(NOW + 3 * 3_600_000).toISOString() }, NOW)).toBe("3 小时后重试");
    expect(detailCooldownLabel({ nextRetryAt: new Date(NOW + 25 * 60_000).toISOString() }, NOW)).toBe("25 分钟后重试");
  });

  it("treats expired or missing cooldowns explicitly", () => {
    expect(detailCooldownLabel({ nextRetryAt: new Date(NOW - 1_000).toISOString() }, NOW)).toBe("可重试");
    expect(detailCooldownLabel({ nextRetryAt: null }, NOW)).toBe("未冷却");
    expect(detailCooldownLabel({ nextRetryAt: "not-a-date" }, NOW)).toBe("冷却时间未知");
  });

  it("describes the failure streak", () => {
    expect(detailRetryFailureLabel({ consecutiveFailures: 3 })).toBe("连续失败 3 次");
    expect(detailRetryFailureLabel({ consecutiveFailures: 0 })).toBe("无失败");
  });
});

describe("recentlyRecoveredStates", () => {
  const state = (asin: string, recoveredCount: number, lastRecoveredAt: string | null) => ({
    orgId: 1,
    marketplace: "amazon.com",
    asin,
    consecutiveFailures: 0,
    lastFailedAt: null,
    nextRetryAt: null,
    lastError: null,
    recoveredCount,
    lastRecoveredAt,
    updatedAt: lastRecoveredAt ?? "2026-12-01T00:00:00.000Z"
  });

  it("keeps only recent recoveries, newest first", () => {
    const now = Date.parse("2026-12-02T10:00:00.000Z");
    const recovered = recentlyRecoveredStates(
      [
        state("B0OLD000001", 2, "2026-11-01T10:00:00.000Z"),
        state("B0NEW000001", 1, "2026-12-02T09:00:00.000Z"),
        state("B0NONE00001", 0, null)
      ],
      { days: 7, now }
    );
    expect(recovered.map((item) => item.asin)).toEqual(["B0NEW000001"]);
  });
});
