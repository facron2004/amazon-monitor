import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const stylesDir = fileURLToPath(new URL(".", import.meta.url));

function readStyle(name: string): string {
  return readFileSync(stylesDir + name, "utf8");
}

const baseCss = readStyle("base.css");
const appleThemeCss = readStyle("apple-theme.css");
const mainTs = readFileSync(fileURLToPath(new URL("../main.ts", import.meta.url)), "utf8");
const indexHtml = readFileSync(fileURLToPath(new URL("../../index.html", import.meta.url)), "utf8");

function styleImports(): string[] {
  return [...mainTs.matchAll(/import "\.\/styles\/([^"]+\.css)";/g)].map((match) => match[1]);
}

describe("apple design tokens", () => {
  it("declares the Apple neutral palette", () => {
    expect(baseCss).toContain("--apple-label: #1d1d1f;");
    expect(baseCss).toContain("--apple-label-secondary: #6e6e73;");
    expect(baseCss).toContain("--apple-label-quaternary: #a1a1a6;");
    expect(baseCss).toContain("--apple-canvas: #f5f5f7;");
    expect(baseCss).toContain("--apple-canvas-raised: #ffffff;");
  });

  it("declares the Apple accent colours", () => {
    expect(baseCss).toContain("--apple-blue: #0071e3;");
    expect(baseCss).toContain("--apple-green: #34c759;");
    expect(baseCss).toContain("--apple-orange: #ff9f0a;");
    expect(baseCss).toContain("--apple-red: #ff3b30;");
    expect(baseCss).toContain("--apple-purple: #af52de;");
  });

  it("keeps the continuous corner scale", () => {
    expect(baseCss).toContain("--radius-xs: 6px;");
    expect(baseCss).toContain("--radius-sm: 10px;");
    expect(baseCss).toContain("--radius-md: 14px;");
    expect(baseCss).toContain("--radius-lg: 18px;");
    expect(baseCss).toContain("--radius-xl: 22px;");
    expect(baseCss).toContain("--radius-2xl: 28px;");
  });

  it("uses the Apple easing curve and hairline elevation", () => {
    expect(baseCss).toContain("--ease-apple: cubic-bezier(0.32, 0.72, 0, 1);");
    expect(baseCss).toContain("0 0 0 0.5px");
  });
});

describe("legacy token bridge", () => {
  it("re-declares the legacy tokens inside the skin layer so late stylesheets cannot win", () => {
    expect(appleThemeCss).toContain("--color-primary: var(--apple-blue);");
    expect(appleThemeCss).toContain("--radius-sm: 10px;");
    expect(appleThemeCss).toContain("--radius-md: 14px;");
    expect(appleThemeCss).toContain("--radius-lg: 18px;");
  });

  it("does not redefine the primary radius scale in the base layer", () => {
    const aliasBlock = baseCss.match(/--radius-(?:sm|md|lg):[^;]+;/g) ?? [];
    expect(aliasBlock).toHaveLength(3);
  });
});

describe("skin layer ordering", () => {
  it("loads base.css first and apple-theme.css last", () => {
    const imports = styleImports();
    expect(imports[0]).toBe("base.css");
    expect(imports[imports.length - 1]).toBe("apple-theme.css");
  });

  it("declares the document colour scheme", () => {
    expect(indexHtml).toContain('<meta name="color-scheme" content="light" />');
    expect(indexHtml).toContain('<meta name="theme-color" content="#f5f5f7" />');
  });
});

describe("readability guards", () => {
  it("keeps button labels readable inside coloured containers", () => {
    expect(appleThemeCss).toContain(".panel-head button span");
    expect(appleThemeCss).toContain(".data-sources-toolbar button span");
  });

  it("keeps the disabled primary button label readable", () => {
    const disabledRule = appleThemeCss.match(/html \.el-button--primary\.is-disabled[\s\S]{0,400}?\}/)?.[0] ?? "";
    expect(disabledRule).toContain("color: #ffffff");
    expect(disabledRule).toContain("opacity:");
  });

  it("honours reduced motion and increased contrast", () => {
    expect(appleThemeCss).toContain("@media (prefers-reduced-motion: reduce)");
    expect(appleThemeCss).toContain("@media (prefers-contrast: more)");
  });

  it("stacks the view toolbars on narrow screens", () => {
    expect(appleThemeCss).toContain("@media (max-width: 760px)");
  });
});

describe("dead code", () => {
  const REMOVED_CLASSES = [
    "hero-chip",
    "hero-chip-quiet",
    "hero-chip-primary",
    "topbar-stat",
    "topbar-stats",
    "topbar-stat-head",
    "topbar-stat-icon",
    "topbar-stat-span",
    "topbar-stat-strong",
    "topbar-stat-small",
    "topbar-copy",
    "topbar-date",
    "topbar-status",
    "metric-icon",
    "metric-note",
    "metric-label",
    "metric--brand",
    "metric--signal",
    "metric--review",
    "metric--alert"
  ];

  it("does not resurrect the removed utility classes", () => {
    const files = readdirSync(stylesDir).filter((file) => file.endsWith(".css"));
    const offenders: string[] = [];

    for (const file of files) {
      const source = readStyle(file);
      for (const className of REMOVED_CLASSES) {
        // Match the class token itself, so ".topbar-status" never flags ".topbar-stat".
        const pattern = new RegExp("(?<![\\w-])\\." + className + "(?![\\w-])", "g");
        if (pattern.test(source)) {
          offenders.push(file + ":" + className);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it("keeps the live metric and topbar styles in place", () => {
    expect(readStyle("dashboard.css")).toContain(".metric {");
    expect(readStyle("apple-theme.css")).toContain(".topbar-date-control");
    expect(readStyle("layout.css")).toContain(".topbar {");
  });
});
