import { describe, expect, it } from "vitest";
import { isNewListing, listingAgeDays, listingAgeLabel, NEW_LISTING_MAX_DAYS } from "./listing-age";

const TODAY = new Date("2026-12-03T08:00:00.000Z");

describe("listing age", () => {
  it("counts whole days since the listing became available", () => {
    expect(listingAgeDays("2026-11-10", TODAY)).toBe(23);
    expect(listingAgeDays("2026-12-03", TODAY)).toBe(0);
    expect(listingAgeDays("2025-12-03", TODAY)).toBe(365);
  });

  it("treats unknown or malformed dates as unknown", () => {
    expect(listingAgeDays(null, TODAY)).toBeNull();
    expect(listingAgeDays("", TODAY)).toBeNull();
    expect(listingAgeDays("not-a-date", TODAY)).toBeNull();
  });

  it("rejects future dates instead of showing negative ages", () => {
    expect(listingAgeDays("2026-12-10", TODAY)).toBeNull();
  });

  it("flags a listing as new only within the 90-day window", () => {
    expect(isNewListing("2026-11-10", TODAY)).toBe(true);
    expect(isNewListing("2026-09-04", TODAY)).toBe(true);
    expect(isNewListing("2026-09-03", TODAY)).toBe(false);
    expect(NEW_LISTING_MAX_DAYS).toBe(90);
    expect(isNewListing(null, TODAY)).toBe(false);
  });

  it("formats the drawer label", () => {
    expect(listingAgeLabel("2026-11-10", TODAY)).toBe("2026-11-10（23 天）");
    expect(listingAgeLabel(null, TODAY)).toBeNull();
  });
});
