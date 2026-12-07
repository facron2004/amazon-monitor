import { expect, it } from "vitest";
import type { CategoryMonitorInput } from "@amazon-monitor/shared";
import { validateCategoryInput } from "./validation.js";

function categoryInput(overrides: Partial<CategoryMonitorInput> = {}): CategoryMonitorInput {
  return {
    name: "Ice Makers",
    marketplace: "amazon.com",
    categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs",
    crawlTopN: 100,
    ...overrides
  } as CategoryMonitorInput;
}

it("rejects category URLs that do not point at an Amazon-owned host", () => {
  // The store is the last gate before the collector navigates to this URL, so a
  // URL that skipped route validation (agent tool, import, restored backup, a
  // hand-edited row) must not be able to store an arbitrary origin.
  for (const categoryUrl of [
    "http://169.254.169.254/latest/meta-data",
    "https://evil.example/zgbs",
    "https://amazon.com.evil.example/zgbs",
    "ftp://www.amazon.com/zgbs"
  ]) {
    expect(() => validateCategoryInput(categoryInput({ categoryUrl }))).toThrow(
      /must point to an Amazon domain|must use http or https/
    );
  }
});

it("keeps accepting the Amazon hosts that are already stored", () => {
  // 历史数据里存在非白名单但 Amazon 自有的 host（m./smile. 子域、未覆盖的国家站），
  // 存储层校验不能把它们变成「编辑一次就报错」。
  for (const categoryUrl of [
    "https://www.amazon.com/Best-Sellers/zgbs",
    "https://www.amazon.de/Best-Sellers/zgbs",
    "https://m.amazon.com/zgbs",
    "https://amazon.in/Best-Sellers/zgbs"
  ]) {
    expect(() => validateCategoryInput(categoryInput({ categoryUrl }))).not.toThrow();
  }
});

it("keeps the legacy error for input that is not a URL at all", () => {
  expect(() => validateCategoryInput(categoryInput({ categoryUrl: "not a url" }))).toThrow(
    "Category URL must be a valid URL"
  );
});
