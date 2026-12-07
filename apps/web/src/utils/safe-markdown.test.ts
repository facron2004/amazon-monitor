import { describe, expect, it } from "vitest";
import { renderSafeMarkdown } from "./safe-markdown";

describe("safe markdown report rendering", () => {
  it("renders headings, lists and tables for report navigation", () => {
    const result = renderSafeMarkdown("# 今日报告\n\n- 第一项\n\n| 指标 | 当前 |\n| --- | ---: |\n| ACOS | 18.6% |");
    expect(result.headings).toEqual([{ id: "report-section-1", text: "今日报告", level: 1 }]);
    expect(result.html).toContain('<h1 id="report-section-1">今日报告</h1>');
    expect(result.html).toContain("<ul>");
    expect(result.html).toContain("<th>指标</th>");
    expect(result.html).toContain("<td>18.6%</td>");
  });

  it("escapes raw HTML and rejects javascript links", () => {
    const result = renderSafeMarkdown('<img src=x onerror="alert(1)">\n\n[点击](javascript:alert(1))');
    expect(result.html).not.toContain("<img");
    expect(result.html).not.toContain("onerror=\"");
    expect(result.html).not.toContain('href="javascript:');
    expect(result.html).toContain("&lt;img");
  });

  it("allows only safe links and preserves inline formatting", () => {
    const result = renderSafeMarkdown("**重点** `code` [Amazon](https://www.amazon.com/dp/B000000000)");
    expect(result.html).toContain("<strong>重点</strong>");
    expect(result.html).toContain("<code>code</code>");
    expect(result.html).toContain('href="https://www.amazon.com/dp/B000000000"');
    expect(result.html).toContain('rel="noopener noreferrer"');
  });

  it("renders fenced code without interpreting its contents", () => {
    const result = renderSafeMarkdown("```html\n<script>alert(1)</script>\n```");
    expect(result.html).toContain("<pre><code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>");
    expect(result.html).not.toContain("<script>");
  });
});
