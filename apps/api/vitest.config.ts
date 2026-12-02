import { defineConfig } from "vitest/config";

/**
 * The API suite is integration-heavy: most cases open a real SQLite store,
 * drive an Express app through supertest and hash an admin password with scrypt.
 * Under a fully parallel run on a busy machine a single case regularly needs
 * more than vitest's 5s default, and a case that times out mid-way can leave
 * `process.env` dirty for the next one — which then fails with an unrelated 401
 * instead of the real timeout. A longer budget keeps the suite honest without
 * switching tests off or serialising the whole workspace.
 *
 * Run a single file when you want to know whether it is slow or broken:
 *   npx vitest run src/server.test.ts
 */
export default defineConfig({
  test: {
    testTimeout: 15000,
    hookTimeout: 15000
  }
});
