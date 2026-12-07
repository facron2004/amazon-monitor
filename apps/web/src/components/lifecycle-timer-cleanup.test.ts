import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const componentDir = fileURLToPath(new URL(".", import.meta.url));
const composableDir = fileURLToPath(new URL("../composables/", import.meta.url));

function readFile(path: string): string {
  return readFileSync(path, "utf8");
}

/**
 * Two one-shot timers outlived their component (P3 in the review): the topbar's
 * deferred command-menu close and the debounced window-resize handler. Neither
 * leaked memory, but both wrote to state / a disposed chart after unmount.
 */
describe("lifecycle timer cleanup", () => {
  it("clears the deferred command-menu close on topbar unmount", () => {
    const source = readFile(componentDir + "AppTopbar.vue");
    expect(source).toContain("commandCloseTimer");
    expect(source).toMatch(/onUnmounted\(\(\) => \{[\s\S]*clearTimeout\(commandCloseTimer\.value\)/);
  });

  it("cancels the pending resize debounce when the view effects unmount", () => {
    const source = readFile(composableDir + "useAppViewEffects.ts");
    expect(source).toContain("createDebouncedCallback(");
    expect(source).toMatch(/onUnmounted\(\(\) => \{[\s\S]*resizeHandler\.cancel\(\)/);
    // The listener has to be removed with the same reference that was added.
    expect(source).toContain('window.removeEventListener("resize", resizeHandler.run)');
  });
});
