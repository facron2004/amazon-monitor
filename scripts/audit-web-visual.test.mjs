import { describe, expect, it } from "vitest";
import {
  escapeRegExp,
  parseArgs,
  parseTabs,
  pickSessionUser,
  readTabs,
  selectTabs
} from "./audit-web-visual.mjs";

describe("visual audit arguments", () => {
  it("reads flag values and standalone switches", () => {
    expect(parseArgs(["--db", "data/other.sqlite", "--port", "4190", "--keep", "--json"])).toEqual({
      db: "data/other.sqlite",
      port: "4190",
      keep: true,
      json: true
    });
  });

  it("falls back to defaults when nothing is passed", () => {
    expect(parseArgs([])).toEqual({});
  });
});

describe("visual audit tab source", () => {
  it("parses tab keys and labels", () => {
    const tabs = parseTabs('  { key: "overview", label: "总览", icon: BarChart3 },\n  { key: "logs", label: "采集中心", icon: Activity },');
    expect(tabs).toEqual([
      { key: "overview", label: "总览" },
      { key: "logs", label: "采集中心" }
    ]);
  });

  it("reads every shipped view from the app tab registry", () => {
    const tabs = readTabs();
    expect(tabs.length).toBe(22);
    expect(tabs.map((tab) => tab.key)).toContain("action-center");
    expect(tabs.map((tab) => tab.key)).toContain("review-voc");
    expect(tabs.every((tab) => tab.label.length > 0)).toBe(true);
  });
});

describe("visual audit session user", () => {
  it("prefers the most privileged role so every view stays reachable", () => {
    const user = pickSessionUser([
      { id: 4, role: "viewer" },
      { id: 2, role: "admin" },
      { id: 3, role: "developer" }
    ]);
    expect(user.id).toBe(2);
  });

  it("keeps the only available user when no admin exists", () => {
    const user = pickSessionUser([{ id: 4, role: "viewer" }]);
    expect(user.id).toBe(4);
  });
});

describe("visual audit view selection", () => {
  const tabs = [
    { key: "overview", label: "总览" },
    { key: "competitors", label: "竞品池" },
    { key: "logs", label: "采集中心" }
  ];

  it("keeps every view when no filter is given", () => {
    expect(selectTabs(tabs, undefined)).toEqual(tabs);
  });

  it("keeps only the requested view keys", () => {
    expect(selectTabs(tabs, "competitors,logs")).toEqual([
      { key: "competitors", label: "竞品池" },
      { key: "logs", label: "采集中心" }
    ]);
  });

  it("ignores unknown view keys", () => {
    expect(selectTabs(tabs, "not-a-view")).toEqual([]);
  });
});

describe("visual audit label matching", () => {
  it("escapes regex metacharacters in view labels", () => {
    expect(escapeRegExp("Listing 健康")).toBe("Listing 健康");
    expect(new RegExp("^" + escapeRegExp("A+B") + "$").test("A+B")).toBe(true);
    expect(new RegExp("^" + escapeRegExp("A+B") + "$").test("AXXB")).toBe(false);
  });
});
