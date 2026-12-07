/**
 * Measures the per-request floor: an authenticated no-op route (`/api/health` is
 * public, so it isolates HTTP + middleware) versus the cheapest session-scoped
 * route. A large gap means middleware/auth work dominates small endpoints.
 *
 * Usage: node --no-warnings --import tsx scripts/perf/floor-probe.ts [dbPath]
 */
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { performance } from "node:perf_hooks";
import { createApiApp } from "../../apps/api/src/server.js";
import { openAppStoreHandle } from "../../apps/api/src/store.js";

const dbPath = process.argv[2] ?? "tmp/perf/bench.sqlite";
if (!existsSync(dbPath)) throw new Error(`Database not found: ${dbPath}`);

const handle = openAppStoreHandle(dbPath);
const users = handle.store.listUsers();
if (users.length === 0) throw new Error("Database has no users");
const session = handle.store.createSession({
  userId: users[0].id,
  expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()
});
const cookie = `amazon_monitor_session=${encodeURIComponent(session.token)}`;
const app = createApiApp(handle.store);
const server: Server = app.listen(0, "127.0.0.1");
await new Promise<void>((done) => server.once("listening", () => done()));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

interface Sample {
  name: string;
  path: string;
  authenticated: boolean;
}

const targets: Sample[] = [
  { name: "health (no auth)", path: "/api/health", authenticated: false },
  { name: "categories.list (auth, 786B)", path: "/api/categories", authenticated: true },
  { name: "data-sources.list (auth, 2B)", path: "/api/data-sources", authenticated: true }
];

const results: Array<Record<string, unknown>> = [];
for (const target of targets) {
  const samples: number[] = [];
  for (let index = 0; index < 120; index += 1) {
    const started = performance.now();
    const response = await fetch(`${baseUrl}${target.path}`, {
      headers: target.authenticated ? { cookie, accept: "application/json" } : { accept: "application/json" }
    });
    await response.text();
    const elapsed = performance.now() - started;
    if (index >= 20) samples.push(elapsed);
  }
  samples.sort((left, right) => left - right);
  const round = (value: number): number => Math.round(value * 100) / 100;
  results.push({
    name: target.name,
    p50Ms: round(samples[Math.floor(samples.length * 0.5)] ?? 0),
    p95Ms: round(samples[Math.floor(samples.length * 0.95)] ?? 0),
    meanMs: round(samples.reduce((sum, value) => sum + value, 0) / samples.length)
  });
}

await new Promise<void>((done) => server.close(() => done()));
handle.close();
console.log(JSON.stringify({ dbPath, results }, null, 2));
