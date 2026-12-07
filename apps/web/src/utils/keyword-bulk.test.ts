import { describe, expect, it } from "vitest";
import { parseKeywordBatch } from "./keyword-bulk";

describe("keyword batch setup", () => {
  it("parses keyword rows with optional marketplace, priority, zip and pages", () => {
    const result = parseKeywordBatch("ice maker,amazon.com,S,97201,3\nmachine glace,amazon.fr,A,75001,2");
    expect(result.errors).toEqual([]);
    expect(result.rows.map((row) => row.input)).toEqual([
      { keyword: "ice maker", marketplace: "amazon.com", priority: "S", zipCode: "97201", crawlPages: 3, status: "enabled" },
      { keyword: "machine glace", marketplace: "amazon.fr", priority: "A", zipCode: "75001", crawlPages: 2, status: "enabled" }
    ]);
  });

  it("skips a header and rejects duplicates, bad marketplaces and page limits", () => {
    const result = parseKeywordBatch("keyword,marketplace\nice maker,amazon.com\nice maker,amazon.com\ninvalid,example.com\nbad pages,amazon.de,C,10115,11");
    expect(result.rows).toHaveLength(1);
    expect(result.errors).toHaveLength(3);
  });
});
