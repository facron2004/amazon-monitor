/**
 * Splits cold-start cost into its three phases so a regression can be attributed:
 *   1. connect     — open the SQLite handle and apply connection pragmas (WAL etc.)
 *   2. initSchema  — CREATE TABLE + ensureColumn + every boot-time migration
 *   3. optimize    — PRAGMA optimize (planner stats refresh)
 *
 * Usage:
 *   node --no-warnings --import tsx scripts/perf/boot-probe.ts [dbPath] [--json out.json]
 */
import { existsSync, statSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { configureDatabase, initSchema } from "../../apps/api/src/store/db.js";

const argv = process.argv.slice(2);
const jsonFlag = argv.indexOf("--json");
const jsonPath = jsonFlag >= 0 ? argv[jsonFlag + 1] : undefined;
const dbPath =
  argv.find((value, index) => !value.startsWith("--") && !(jsonFlag >= 0 && index === jsonFlag + 1)) ??
  "tmp/perf/bench.sqlite";
if (!existsSync(dbPath)) throw new Error(`Database not found: ${dbPath}`);
const sizeMb = Math.round((statSync(dbPath).size / 1024 / 1024) * 10) / 10;
const round = (value: number): number => Math.round(value * 100) / 100;

const connectStarted = performance.now();
const db = new DatabaseSync(dbPath);
configureDatabase(db);
const connectMs = round(performance.now() - connectStarted);

const schemaStarted = performance.now();
initSchema(db);
const initSchemaMs = round(performance.now() - schemaStarted);

const optimizeStarted = performance.now();
db.exec("PRAGMA optimize");
const optimizeMs = round(performance.now() - optimizeStarted);

const closeStarted = performance.now();
db.close();
const closeMs = round(performance.now() - closeStarted);

const result = {
  dbPath,
  sizeMb,
  connectMs,
  initSchemaMs,
  optimizeMs,
  closeMs,
  totalMs: round(connectMs + initSchemaMs + optimizeMs + closeMs)
};
const output = `${JSON.stringify(result, null, 2)}\n`;
if (jsonPath) writeFileSync(jsonPath, output, "utf8");
process.stdout.write(output);
