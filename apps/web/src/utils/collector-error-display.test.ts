import { describe, expect, it } from "vitest";
import {
  cleanCollectorError,
  summarizeCollectorError
} from "./collector-error-display";

const RAW_PLAYWRIGHT_ERROR =
  "page.waitForSelector: Timeout 90000ms exceeded. Call log: \x1b[2m - waiting for locator('[data-component-type=\"s-search-result\"]')\x1b[22m to be visible\n  Screenshot: E:\\Program\\Amazon\\apps\\api\\data\\collector-screenshots\\2026-11-26-nugget-ice-maker-p1-no-search-cards.png";

describe("cleanCollectorError", () => {
  it("returns empty string for nullish or empty input", () => {
    expect(cleanCollectorError(null)).toBe("");
    expect(cleanCollectorError(undefined)).toBe("");
    expect(cleanCollectorError("")).toBe("");
  });

  it("strips ANSI escape sequences", () => {
    const cleaned = cleanCollectorError("\x1b[2mdim\x1b[22m plain");
    expect(cleaned).not.toMatch(/\x1b/);
    expect(cleaned).toBe("dim plain");
  });

  it("collapses newlines and whitespace runs into single spaces", () => {
    expect(cleanCollectorError("line one\n  line   two\t\tthree")).toBe(
      "line one line two three"
    );
  });

  it("trims surrounding whitespace", () => {
    expect(cleanCollectorError("  padded  ")).toBe("padded");
  });
});

describe("summarizeCollectorError", () => {
  it("keeps the first cause and drops the Playwright call log trace", () => {
    const summary = summarizeCollectorError(RAW_PLAYWRIGHT_ERROR);
    expect(summary).toContain("page.waitForSelector: Timeout 90000ms exceeded.");
    expect(summary).not.toContain("Call log:");
    expect(summary).not.toContain("waiting for locator");
    expect(summary).not.toMatch(/\x1b/);
  });

  it("keeps short single-line errors verbatim", () => {
    expect(summarizeCollectorError("Amazon blocked review collection")).toBe(
      "Amazon blocked review collection"
    );
  });

  it("truncates long errors with an ellipsis at the configured length", () => {
    const long = "x".repeat(300);
    const summary = summarizeCollectorError(long, 50);
    expect(summary.length).toBe(50);
    expect(summary.endsWith("…")).toBe(true);
  });

  it("returns empty string for nullish input", () => {
    expect(summarizeCollectorError(null)).toBe("");
    expect(summarizeCollectorError(undefined)).toBe("");
  });
});
