import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createFocusScope, handleDialogEscape, isEscapeKey, nextTrappedFocusIndex, type FocusableLike } from "../composables/useDialogA11y";
import { activateRowOnKey, isRowActivationKey } from "../utils/interactive-row";

const componentDir = fileURLToPath(new URL(".", import.meta.url));

function readComponent(relativePath: string): string {
  return readFileSync(componentDir + relativePath, "utf8");
}

function focusable(isConnected = true): FocusableLike & { focus: ReturnType<typeof vi.fn> } {
  const focus = vi.fn();
  return { focus, isConnected };
}

/**
 * Drawer keyboard contract: the four hand-rolled drawers had no dialog
 * semantics at all — grep for `role="dialog"` / `aria-modal` / `Escape` in them
 * returned zero hits, so screen readers never announced them and keyboard users
 * could not dismiss them. Escape now closes; focus enters the panel and returns
 * to whatever opened it.
 */
describe("drawer dialog semantics", () => {
  it("closes on Escape", () => {
    const close = vi.fn();
    expect(handleDialogEscape({ key: "Escape" }, close)).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("accepts the legacy Esc key name", () => {
    const close = vi.fn();
    expect(handleDialogEscape({ key: "Esc" }, close)).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("leaves every other key alone", () => {
    const close = vi.fn();
    for (const key of ["Enter", "Tab", "ArrowDown", " "]) {
      expect(handleDialogEscape({ key }, close)).toBe(false);
    }
    expect(close).not.toHaveBeenCalled();
    expect(isEscapeKey("escape")).toBe(false);
  });

  it("does not double-close when another handler already consumed the key", () => {
    const close = vi.fn();
    expect(handleDialogEscape({ key: "Escape", defaultPrevented: true }, close)).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  it("moves focus into the drawer and hands it back to the trigger", () => {
    const trigger = focusable();
    const container = focusable();
    const body = focusable();
    const scope = createFocusScope({ activeElement: () => trigger, body: () => body });

    scope.capture();
    scope.enter(container);
    expect(container.focus).toHaveBeenCalledWith({ preventScroll: true });

    scope.release();
    expect(trigger.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(body.focus).not.toHaveBeenCalled();
  });

  it("falls back to <body> when the trigger was re-rendered away", () => {
    const trigger = focusable(false);
    const body = focusable();
    const scope = createFocusScope({ activeElement: () => trigger, body: () => body });

    scope.capture();
    expect(scope.restoreTarget()).toBe(body);

    scope.release();
    expect(trigger.focus).not.toHaveBeenCalled();
    expect(body.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("falls back to <body> when nothing was focused before opening", () => {
    const body = focusable();
    const scope = createFocusScope({ activeElement: () => null, body: () => body });

    scope.capture();
    scope.release();

    expect(body.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("clears the captured trigger after handing focus back once", () => {
    const trigger = focusable();
    const body = focusable();
    const scope = createFocusScope({ activeElement: () => trigger, body: () => body });

    scope.capture();
    scope.release();
    expect(trigger.focus).toHaveBeenCalledTimes(1);

    // A second release must not keep stealing focus back to the old trigger.
    scope.release();
    expect(trigger.focus).toHaveBeenCalledTimes(1);
    expect(body.focus).toHaveBeenCalledTimes(1);
  });
});

/**
 * Simple modal dialogs (category management, keyword deletion) trap Tab inside
 * the panel; the long side drawers keep the trap off so Element Plus poppers
 * rendered into <body> stay reachable.
 */
describe("modal focus trap", () => {
  it("wraps forward from the last focusable element", () => {
    expect(nextTrappedFocusIndex(2, 3, false)).toBe(0);
    expect(nextTrappedFocusIndex(2, 3, true)).toBe(1);
  });

  it("wraps backwards from the first element", () => {
    expect(nextTrappedFocusIndex(0, 3, true)).toBe(2);
  });

  it("moves inside the list without wrapping", () => {
    expect(nextTrappedFocusIndex(0, 3, false)).toBe(1);
    expect(nextTrappedFocusIndex(1, 3, false)).toBe(2);
  });

  it("enters at the first element when focus is outside the dialog", () => {
    expect(nextTrappedFocusIndex(-1, 3, false)).toBe(0);
  });

  it("is a no-op without focusable elements", () => {
    expect(nextTrappedFocusIndex(0, 0, false)).toBe(-1);
  });

  for (const path of ["categories/CategoryHeader.vue", "KeywordMonitorPanel.vue"]) {
    it(`${path} opts into the trap and exposes modal semantics`, () => {
      const source = readComponent(path);
      expect(source).toContain("trapFocus: true");
      expect(source).toContain('aria-modal="true"');
      expect(source).toContain('tabindex="-1"');
    });
  }
});

describe("drawer markup", () => {
  const drawers = [
    "action-center/InsightEventDrawer.vue",
    "categories/ProductDetailDrawer.vue",
    "CategoryDailyBriefingDrawer.vue",
    "CompetitorDrawerPanel.vue"
  ];

  for (const path of drawers) {
    it(`${path} is a labelled, modal, Escape-aware dialog`, () => {
      const source = readComponent(path);
      expect(source).toContain('role="dialog"');
      expect(source).toContain('aria-modal="true"');
      expect(source).toMatch(/aria-label="[^"]+"/);
      expect(source).toContain('tabindex="-1"');
      expect(source).toContain("useDialogA11y({");
      expect(source).toContain("onClose:");
    });
  }
});

/**
 * Click-only rows/cells: keyboard users could not select a row at all. Enter and
 * Space now activate the same handler.
 */
describe("clickable row keyboard access", () => {
  it("activates on Enter", () => {
    const select = vi.fn();
    expect(activateRowOnKey({ key: "Enter" }, select)).toBe(true);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("activates on Space and prevents the page scroll", () => {
    const select = vi.fn();
    const preventDefault = vi.fn();
    expect(activateRowOnKey({ key: " ", preventDefault }, select)).toBe(true);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("accepts the legacy Spacebar key name", () => {
    expect(isRowActivationKey("Spacebar")).toBe(true);
  });

  it("ignores non-activation keys, held-down keys and shortcuts", () => {
    const select = vi.fn();
    for (const key of ["Tab", "ArrowDown", "Escape", "a"]) {
      expect(activateRowOnKey({ key }, select)).toBe(false);
    }
    expect(activateRowOnKey({ key: "Enter", repeat: true }, select)).toBe(false);
    expect(activateRowOnKey({ key: "Enter", ctrlKey: true }, select)).toBe(false);
    expect(activateRowOnKey({ key: "Enter", metaKey: true }, select)).toBe(false);
    expect(activateRowOnKey({ key: " ", altKey: true }, select)).toBe(false);
    expect(select).not.toHaveBeenCalled();
  });

  const tableRows = [
    "categories/CategoryDiffPanel.vue",
    "CategoryBoardPanel.vue",
    "OverviewKeywordHealthPanel.vue",
    "KeywordMonitorPanel.vue",
    "CompetitorPoolTable.vue"
  ];

  for (const path of tableRows) {
    it(`${path} keeps table semantics and adds keyboard activation`, () => {
      const source = readComponent(path);
      expect(source).toContain('tabindex="0"');
      expect(source).toContain("activateRowOnKey(");
      // Overriding the implicit row/cell role breaks table navigation, so the
      // fix deliberately stops at tabindex + Enter/Space for <tr>/<td>.
      expect(source).not.toContain('role="button"');
    });
  }

  it("the event card is a real button role", () => {
    const source = readComponent("action-center/InsightEventList.vue");
    expect(source).toContain('role="button"');
    expect(source).toContain('tabindex="0"');
    expect(source).toContain("activateRowOnKey(");
  });
});
