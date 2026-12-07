import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Cold Chromium launches can exceed Vitest's 5s default on a busy host.
    testTimeout: 15_000,
    // Every file launches its own Chromium. Running them in parallel starves the
    // machine (multiple browsers + the fixture servers) and produces flaky
    // timeouts that pass on a serial rerun, so the suite is serial on purpose.
    fileParallelism: false,
    include: ["src/**/*.browser.test.ts", "src/**/browser.test.ts"]
  }
});
