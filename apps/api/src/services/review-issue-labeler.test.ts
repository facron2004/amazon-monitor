import { describe, expect, it } from "vitest";
import { labelReviewIssuesByRules, parseModelIssueLabels } from "./review-issue-labeler.js";
import { reviewInsightDocument } from "../test-support/review-insight-fixtures.js";

describe("rule VOC baseline and strict model-label boundary", () => {
  it("labels recurring leak mentions once and returns exact original quotes", () => {
    const document = reviewInsightDocument({ content: "The lid is leaking. It leaks again. This machine is noisy." });
    const labels = labelReviewIssuesByRules(document);
    expect(labels.filter((label) => label.issueCode === "water_leak")).toHaveLength(1);
    expect(labels).toEqual(expect.arrayContaining([
      expect.objectContaining({ issueCode: "water_leak", polarity: "complaint", confidence: null }),
      expect.objectContaining({ issueCode: "noise", polarity: "complaint" }),
    ]));
    expect(labels.every((label) => document.content.includes(label.evidenceQuote))).toBe(true);
  });
  it.each(["It is not leaking anymore.", "The lid does not leak.", "There is no leaking.", "The lid is leak-free.", "现在没有漏水。"])("does not turn negation into a complaint: %s", (content) => {
    const labels = labelReviewIssuesByRules(reviewInsightDocument({ title: "Leaking lid", content, rating: 1 }));
    expect(labels.find((label) => label.issueCode === "water_leak")?.polarity).toBe("neutral");
  });
  it("separates contrast clauses and records praise and QA without low-star complaint inference", () => {
    const mixed = labelReviewIssuesByRules(reviewInsightDocument({ content: "It is not leaking anymore but it is noisy." }));
    expect(mixed.find((label) => label.issueCode === "noise")?.polarity).toBe("complaint");
    expect(labelReviewIssuesByRules(reviewInsightDocument({ content: "Cleaning is easy.", rating: 5 }))[0]?.polarity).toBe("praise");
    expect(labelReviewIssuesByRules(reviewInsightDocument({ documentType: "qa", rating: 1, content: "Does the lid leak?" }))[0]?.polarity).toBe("unclear");
  });
  it("allows manual/model semantic labels for a phrase outside the keyword baseline", () => {
    const document = reviewInsightDocument({ content: "My countertop is wet." });
    expect(labelReviewIssuesByRules(document)).toEqual([]);
    expect(parseModelIssueLabels({ labels: [{ issueCode: "water_leak", polarity: "complaint", evidenceQuote: document.content, confidence: 0.7 }] }, document)[0]?.issueCode).toBe("water_leak");
  });
  it("rejects invented quotes, invalid labels, duplicate issues and tool-like model fields", () => {
    const document = reviewInsightDocument();
    const label = { issueCode: "water_leak", polarity: "complaint", evidenceQuote: document.content, confidence: null };
    for (const output of [{ labels: [{ ...label, evidenceQuote: "A fabricated defect." }] }, { labels: [{ ...label, confidence: 2 }] },
      { labels: [{ ...label, polarity: "certain_failure" }] }, { labels: [label, label] }, { labels: [label], tool_calls: [{ name: "send_message" }] }]) {
      expect(() => parseModelIssueLabels(output, document)).toThrow();
    }
  });
  it("keeps long evidence quotes bounded and inside a single original field", () => {
    const document = reviewInsightDocument({ content: `${"Synthetic context ".repeat(200)}the lid is leaking badly.` });
    const label = labelReviewIssuesByRules(document).find((row) => row.issueCode === "water_leak")!;
    expect(label.evidenceQuote.length).toBeLessThanOrEqual(1000);
    expect(document.content.includes(label.evidenceQuote)).toBe(true);
  });
});
