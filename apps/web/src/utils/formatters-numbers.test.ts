import { describe, expect, it } from "vitest";
import { formatCompactCount } from "./formatters-numbers";

describe("formatCompactCount", () => {
  it("keeps Amazon's bucket floors compact", () => {
    // The stored value is the lower bound of the "x+ bought in past month" bucket.
    expect(formatCompactCount(1000)).toBe("1K");
    expect(formatCompactCount(2000)).toBe("2K");
    expect(formatCompactCount(10000)).toBe("10K");
    expect(formatCompactCount(1_500_000)).toBe("1.5M");
    expect(formatCompactCount(2_000_000)).toBe("2M");
  });

  it("leaves small counts and empty values alone", () => {
    expect(formatCompactCount(500)).toBe("500");
    expect(formatCompactCount(0)).toBe("0");
    expect(formatCompactCount(null)).toBe("-");
    expect(formatCompactCount(undefined)).toBe("-");
  });
});
