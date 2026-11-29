import { describe, expect, it, vi } from "vitest";
import { formatDuration, ts } from "./log.js";

describe("formatDuration", () => {
  it("renders sub-second durations in milliseconds", () => {
    expect(formatDuration(0)).toBe("0ms");
    expect(formatDuration(500)).toBe("500ms");
    expect(formatDuration(999)).toBe("999ms");
  });

  it("renders sub-minute durations with one decimal", () => {
    expect(formatDuration(1_000)).toBe("1.0s");
    expect(formatDuration(1_500)).toBe("1.5s");
    expect(formatDuration(59_940)).toBe("59.9s");
  });

  it("carries rounded seconds into the next minute instead of printing 60s", () => {
    expect(formatDuration(899_700)).toBe("15m0s");
    expect(formatDuration(1_799_700)).toBe("30m0s");
    expect(formatDuration(59_999)).toBe("1m0s");
  });

  it("renders whole minutes without an hour prefix", () => {
    expect(formatDuration(60_000)).toBe("1m0s");
    expect(formatDuration(90_000)).toBe("1m30s");
    expect(formatDuration(3_599_000)).toBe("59m59s");
  });

  it("switches to hours once the duration reaches an hour", () => {
    expect(formatDuration(3_600_000)).toBe("1h0m0s");
    expect(formatDuration(3_661_000)).toBe("1h1m1s");
    expect(formatDuration(7_200_000)).toBe("2h0m0s");
    expect(formatDuration(86_400_000)).toBe("24h0m0s");
  });

  it("never emits a seconds component of 60", () => {
    for (let ms = 0; ms <= 7_200_000; ms += 997) {
      const rendered = formatDuration(ms);
      expect(rendered).not.toMatch(/(?:^|[hm])60s$/);
    }
  });
});

describe("ts", () => {
  it("formats the Shanghai wall clock for log prefixes", () => {
    vi.setSystemTime(new Date("2026-11-26T16:00:00Z"));
    try {
      expect(ts()).toBe("2026/11/27 00:00:00");
    } finally {
      vi.useRealTimers();
    }
  });
});