import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const stylesDir = fileURLToPath(new URL(".", import.meta.url));

function readStyle(name: string): string {
  return readFileSync(stylesDir + name, "utf8");
}

const tokensCss = readStyle("tokens.css");
const baseCss = readStyle("base.css");
const appleThemeCss = readStyle("apple-theme.css");
const mainTs = readFileSync(fileURLToPath(new URL("../main.ts", import.meta.url)), "utf8");
const indexHtml = readFileSync(fileURLToPath(new URL("../../index.html", import.meta.url)), "utf8");

function styleImports(): string[] {
  return [...mainTs.matchAll(/import "\.\/styles\/([^"]+\.css)";/g)].map((match) => match[1]);
}

const styleFiles = readdirSync(stylesDir).filter((file) => file.endsWith(".css"));

describe("token source of truth", () => {
  it("declares the Apple neutral palette in tokens.css", () => {
    expect(tokensCss).toContain("--apple-label: #1d1d1f;");
    expect(tokensCss).toContain("--apple-label-secondary: #636366;");
    expect(tokensCss).toContain("--apple-label-quaternary: #a1a1a6;");
    expect(tokensCss).toContain("--apple-canvas: #f5f5f7;");
    expect(tokensCss).toContain("--apple-canvas-raised: #ffffff;");
  });

  it("declares the Apple accent colours in tokens.css", () => {
    expect(tokensCss).toContain("--apple-blue: #0071e3;");
    expect(tokensCss).toContain("--apple-green: #34c759;");
    expect(tokensCss).toContain("--apple-orange: #ff9f0a;");
    expect(tokensCss).toContain("--apple-red: #ff3b30;");
    expect(tokensCss).toContain("--apple-purple: #af52de;");
  });

  it("keeps a four-step corner scale", () => {
    expect(tokensCss).toContain("--radius-control: 6px;");
    expect(tokensCss).toContain("--radius-inline: 8px;");
    expect(tokensCss).toContain("--radius-card: 10px;");
    expect(tokensCss).toContain("--radius-panel: 12px;");
    expect(tokensCss).not.toContain("--radius-xl:");
    expect(tokensCss).not.toContain("--radius-2xl:");
  });

  it("declares the Pro density scale", () => {
    const density: Record<string, string> = {
      "--density-row-h": "28px",
      "--density-row-h-media": "44px",
      "--density-head-h": "28px",
      "--density-cell-pad-y": "6px",
      "--density-cell-pad-x": "10px",
      "--density-panel-pad": "12px 14px",
      "--density-panel-gap": "10px",
      "--density-page-pad": "14px 16px",
      "--density-control-h": "28px",
      "--density-button-h": "26px",
      "--density-icon-button-h": "24px",
      "--density-sidebar-item-h": "26px",
      "--density-pill-h": "18px",
      "--density-toolbar-h": "36px"
    };
    for (const [name, value] of Object.entries(density)) {
      expect(tokensCss).toContain(name + ": " + value + ";");
    }
  });

  it("declares the reduced type scale", () => {
    expect(tokensCss).toContain("--text-2xs: 11px;");
    expect(tokensCss).toContain("--text-xs: 12px;");
    expect(tokensCss).toContain("--text-sm: 12.5px;");
    expect(tokensCss).toContain("--text-base: 13px;");
    expect(tokensCss).toContain("--text-md: 15px;");
    expect(tokensCss).toContain("--text-lg: 17px;");
    expect(tokensCss).not.toContain("--text-xl:");
    expect(tokensCss).not.toContain("--text-2xl:");
  });

  it("uses the Apple easing curve and hairline elevation", () => {
    expect(tokensCss).toContain("--ease-apple: cubic-bezier(0.32, 0.72, 0, 1);");
    expect(tokensCss).toContain("0 0 0 0.5px");
  });

  it("never declares a token in terms of itself", () => {
    // A self-reference (--apple-label: var(--apple-label)) silently voids
    // the whole palette, so it must never survive a token rewrite.
    const selfReferencing = [
      ...tokensCss.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*var\(\s*\1\s*\)/g)
    ].map((match) => match[1]);
    expect(selfReferencing).toEqual([]);
  });

  it("declares every palette colour as a literal value", () => {
    for (const name of [
      "--apple-label",
      "--apple-label-secondary",
      "--apple-label-tertiary",
      "--apple-label-quaternary",
      "--apple-canvas",
      "--apple-canvas-sunken",
      "--apple-separator-opaque",
      "--apple-blue",
      "--apple-green-text",
      "--apple-green-tint",
      "--apple-orange-text",
      "--apple-orange-tint",
      "--apple-red-text",
      "--apple-red-tint",
      "--apple-purple-tint"
    ]) {
      const match = tokensCss.match(new RegExp(name + "\\s*:\\s*([^;]+);"));
      expect(match, name + " must be declared").not.toBeNull();
      expect(match?.[1]?.trim(), name + " must be a literal colour").toMatch(/^#[0-9a-fA-F]{3,8}$/);
    }
  });
});

describe("legacy token bridge", () => {
  it("maps every legacy family onto the Apple palette in one place", () => {
    expect(tokensCss).toContain("--ops-bg: var(--apple-canvas);");
    expect(tokensCss).toContain("--ops3-canvas: var(--apple-canvas);");
    expect(tokensCss).toContain("--workspace-surface: #ffffff;");
    expect(tokensCss).toContain("--bg-base: var(--apple-canvas);");
    expect(tokensCss).toContain("--color-primary: var(--apple-blue);");
    expect(tokensCss).toContain("--radius-sm: var(--radius-control);");
    expect(tokensCss).toContain("--radius-md: var(--radius-card);");
    expect(tokensCss).toContain("--radius-lg: var(--radius-panel);");
  });

  it("declares each global token exactly once, inside tokens.css", () => {
    const watched = [
      "--ops-bg:",
      "--ops3-canvas:",
      "--workspace-surface:",
      "--bg-base:",
      "--text-primary:",
      "--color-primary:",
      "--radius-sm:",
      "--radius-md:",
      "--radius-lg:",
      "--apple-blue:",
      "--shadow-md:",
      "--space-3:",
      "--duration-fast:",
      "--ease-apple:",
      "--transition-fast:",
      "--font-family:"
    ];

    for (const token of watched) {
      const pattern = new RegExp(token.replace(/[-]/g, "\\-"), "g");
      const owners = styleFiles.filter((file) => pattern.test(readStyle(file)));
      expect(owners, token + " must be declared in exactly one stylesheet").toEqual(["tokens.css"]);
    }
  });

  it("keeps the base layer free of token declarations", () => {
    expect(baseCss).not.toContain("--apple-label:");
    expect(baseCss).not.toContain("--ops-bg:");
    expect(baseCss).not.toContain("--radius-sm:");
  });
});

describe("skin layer ordering", () => {
  it("loads tokens.css first and apple-theme.css last", () => {
    const imports = styleImports();
    expect(imports[0]).toBe("tokens.css");
    expect(imports[imports.length - 1]).toBe("apple-theme.css");
    expect(imports).toContain("base.css");
  });

  it("declares the document colour scheme", () => {
    expect(indexHtml).toContain('<meta name="color-scheme" content="light" />');
    expect(indexHtml).toContain('<meta name="theme-color" content="#f5f5f7" />');
  });
});

describe("density primitives", () => {
  it("ships the shared Pro layout vocabulary", () => {
    for (const selector of [
      ".ap-page",
      ".ap-toolbar",
      ".ap-toolbar__title",
      ".ap-toolbar__meta",
      ".ap-toolbar__actions",
      ".ap-kpi-strip",
      ".ap-kpi-strip__item",
      ".ap-kpi-strip__value",
      ".ap-panel",
      ".ap-panel__head",
      ".ap-table",
      ".ap-cell--num",
      ".ap-cell--stack",
      ".ap-pill",
      ".ap-empty"
    ]) {
      expect(appleThemeCss, selector + " must exist").toContain(selector);
    }
  });

  it("drives the shared table density from the tokens", () => {
    expect(appleThemeCss).toContain("height: var(--density-row-h);");
    expect(appleThemeCss).toContain("padding: var(--density-cell-pad-y) var(--density-cell-pad-x);");
    expect(appleThemeCss).toContain("height: var(--density-head-h);");
  });

  it("keeps the shell compact", () => {
    expect(appleThemeCss).toContain("grid-template-columns: 216px minmax(0, 1fr);");
    expect(appleThemeCss).toContain("min-height: var(--density-toolbar-h);");
    expect(appleThemeCss).toContain("min-height: var(--density-sidebar-item-h);");
  });
});

describe("Element Plus density", () => {
  it("shrinks the base font and radius scale", () => {
    // The --el-* variable bridge lives in tokens.css (single source of truth).
    expect(tokensCss).toContain("--el-font-size-base: 12px;");
    expect(tokensCss).toContain("--el-border-radius-base: 6px;");
    expect(tokensCss).toContain("--el-border-radius-small: 4px;");
  });

  it("compacts the table, tag and button internals", () => {
    expect(appleThemeCss).toContain("html .el-table td.el-table__cell");
    expect(appleThemeCss).toContain("padding: 5px 0;");
    expect(appleThemeCss).toContain("height: var(--density-pill-h);");
    expect(appleThemeCss).toContain("min-height: var(--density-button-h);");
    expect(appleThemeCss).toContain("min-height: var(--density-control-h);");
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
    const offenders: string[] = [];

    for (const file of styleFiles) {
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
