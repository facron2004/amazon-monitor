import { describe, expect, it } from "vitest";
import { mapRawReviewCard, parseHelpfulVotes, parseReviewDateText, parseReviewRating, parseReviewVariant, parseVerifiedPurchase } from "./review-card-parser.js";

describe("parseReviewRating", () => {
  it.each([
    ["4.5 out of 5 stars", 4.5],
    ["4,5 von 5 Sternen", 4.5],
    ["4,5 sur 5 étoiles", 4.5],
    ["5つ星のうち4.5", 4.5],
    ["4.5 de 5 estrellas", 4.5],
    ["3,0 von 5 Sternen", 3],
    ["", null],
    ["loved it", null],
    ["9.9 out of 5 stars", null]
  ])("parses %s", (input, expected) => {
    expect(parseReviewRating(input)).toBe(expected);
  });
});

describe("parseReviewDateText", () => {
  it.each([
    ["Reviewed in the United States on March 14, 2026", "2026-03-14"],
    ["Bewertet in Deutschland am 14. März 2026", "2026-03-14"],
    ["Commenté en France le 14 mars 2026", "2026-03-14"],
    ["Opinión en España el 14 de marzo de 2026", "2026-03-14"],
    ["Recensito in Italia il 14 marzo 2026", "2026-03-14"],
    ["2026年3月14日に日本でレビューされました", "2026-03-14"],
    ["Reviewed in Canada on December 1, 2025", "2025-12-01"],
    ["no date here", null],
    ["", null]
  ])("parses %s", (input, expected) => {
    expect(parseReviewDateText(input)).toBe(expected);
  });
});

describe("parseHelpfulVotes", () => {
  it.each([
    ["12 people found this helpful", 12],
    ["One person found this helpful", 1],
    ["Eine Person fand dies hilfreich", 1],
    ["12 Personen fanden dies hilfreich", 12],
    ["1人がこれが役に立ったと考えています", 1],
    ["38人がこれが役に立ったと考えています", 38],
    ["", null]
  ])("parses %s", (input, expected) => {
    expect(parseHelpfulVotes(input)).toBe(expected);
  });
});

describe("parseReviewVariant", () => {
  it.each([
    ["Color: Black", "Black"],
    ["Farbe: Schwarz", "Schwarz"],
    ["色: ブラック", "ブラック"],
    ["Style: 2-Pack\nColor: Black", "2-Pack"],
    ["no variant", null],
    ["", null]
  ])("parses %s", (input, expected) => {
    expect(parseReviewVariant(input)).toBe(expected);
  });
});

describe("parseVerifiedPurchase", () => {
  it("detects verified purchase across marketplaces", () => {
    expect(parseVerifiedPurchase("Verified Purchase")).toBe(true);
    expect(parseVerifiedPurchase("Verifizierter Kauf")).toBe(true);
    expect(parseVerifiedPurchase("購入済み")).toBe(true);
    expect(parseVerifiedPurchase("")).toBe(false);
    expect(parseVerifiedPurchase("Vine Voice")).toBe(false);
  });
});

describe("mapRawReviewCard", () => {
  const base = {
    externalId: "customer_review-RTEST0001",
    ratingText: "5.0 out of 5 stars",
    title: "Excellent leaf blower",
    body: "Battery lasts the whole yard.",
    dateText: "Reviewed in the United States on May 15, 2026",
    reviewerName: "Alice",
    variantText: "Color: Black",
    verifiedText: "Verified Purchase",
    helpfulText: "7 people found this helpful"
  };

  it("maps a full raw card into a structured review", () => {
    expect(mapRawReviewCard(base)).toEqual({
      externalReviewId: "customer_review-RTEST0001",
      rating: 5,
      title: "Excellent leaf blower",
      body: "Battery lasts the whole yard.",
      reviewDate: "2026-05-15",
      reviewerName: "Alice",
      variant: "Black",
      verifiedPurchase: true,
      helpfulVotes: 7
    });
  });

  it("keeps a review with an unparseable date instead of fabricating one", () => {
    const mapped = mapRawReviewCard({ ...base, dateText: "Reviewed on Tuesday" });
    expect(mapped).not.toBeNull();
    expect(mapped?.reviewDate).toBeNull();
  });

  it("drops cards without a parseable rating or without title/body", () => {
    expect(mapRawReviewCard({ ...base, ratingText: "" })).toBeNull();
    expect(mapRawReviewCard({ ...base, title: "" })).toBeNull();
    expect(mapRawReviewCard({ ...base, body: "" })).toBeNull();
  });

  it("strips star-rating and date noise bundled into the review title", () => {
    const mapped = mapRawReviewCard({
      ...base,
      title: "5.0 out of 5 stars\n\nExcellent leaf blower\nReviewed in the United States on May 15, 2026"
    });
    expect(mapped?.title).toBe("Excellent leaf blower");
  });
});
