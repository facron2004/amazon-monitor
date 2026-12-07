#!/usr/bin/env node
/**
 * PostgreSQL SQL dialect gate.
 *
 * The API store layer is written against a small synchronous `StoreDatabase`
 * facade that runs on SQLite (desktop / local dev) and PostgreSQL (service).
 * Everything that reaches PostgreSQL must therefore be valid PostgreSQL —
 * SQLite-only syntax either fails outright or, worse, silently misbehaves.
 *
 * This script statically extracts every SQL literal in the backend, decides
 * whether it can reach the PostgreSQL dialect, and reports:
 *
 *   error   SQLite-only construct on a path that runs against PostgreSQL.
 *   warn    Valid SQL with a PostgreSQL performance or semantics hazard
 *           (non-sargable predicate, leading-wildcard LIKE, CSV aggregation…).
 *   info    SQLite-only construct correctly confined to a SQLite-only module.
 *
 * A module is "SQLite only" when it imports `node:sqlite`, is a test file, or is
 * listed explicitly below. Everything else is shared code and must be
 * dialect-correct.
 *
 * Usage: node scripts/verify-postgres-sql.mjs [--json <path>] [--verbose] [--errors-only]
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";

const root = process.cwd();
const args = process.argv.slice(2);
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;
const verbose = args.includes("--verbose");
const errorsOnly = args.includes("--errors-only");

const scanRoots = ["apps/api/src", "packages/shared/src", "scripts"];
const skipDir = new Set(["node_modules", "dist", ".git", "tmp", "coverage", ".playwright-mcp"]);

/**
 * Tools that are SQLite by nature: they read a local database file, build a
 * SQLite fixture, or are the SQLite adapter itself.
 */
const sqliteOnlyModules = new Map([
  ["apps/api/src/store/sqlite-storage.ts", "SQLite storage introspection"],
  ["apps/api/src/store/db.ts", "SQLite bootstrap: PRAGMA + createTables"],
  ["apps/api/src/store/store.ts", "SQLite handle factory: PRAGMA optimize / wal_checkpoint"],
  ["apps/api/src/store.ts", "SQLite handle factory: PRAGMA optimize / wal_checkpoint"],
  ["apps/api/src/store/db-backup.ts", "SQLite online backup + integrity_check"],
  ["apps/api/src/store/db-backup-cli.ts", "SQLite backup CLI"],
  ["apps/api/src/db-backup-cli.ts", "SQLite backup CLI"],
  ["apps/api/src/db-backup-verify-cli.ts", "SQLite backup verification CLI"],
  ["apps/api/src/db-backup-drill-cli.ts", "SQLite restore-drill CLI"],
  ["apps/api/src/store/postgres-database.ts", "PostgreSQL adapter (contains the '?' rewriter)"],
  ["apps/api/src/store/postgres-query-worker.mjs", "PostgreSQL adapter"],
  ["apps/api/src/agent-os/schema.ts", "SQLite DDL bootstrap; initializeAgentOsSchema() returns early on PostgreSQL"],
  ["apps/api/src/agent-os/intelligence-schema.ts", "SQLite DDL bootstrap; initializeIntelligenceSchema() returns early on PostgreSQL"],
  ["apps/api/src/agent-os/action-execution-schema.ts", "SQLite DDL bootstrap; initializeActionExecutionSchema() returns early on PostgreSQL"],
  ["scripts/migrate-sqlite-to-postgres.ts", "one-way SQLite -> PostgreSQL copier"],
  ["scripts/postgres-migration-schema.ts", "reads the SQLite catalog to generate PostgreSQL DDL"],
  ["scripts/package-upgrade-fixture.mjs", "builds a legacy SQLite fixture"],
  ["scripts/inspect-sqlite-storage.ts", "reads a SQLite file"],
  ["scripts/benchmark-effective-metrics.ts", "benchmarks a SQLite file"],
  ["scripts/benchmark-detail-breaker.ts", "benchmarks a SQLite file"],
  ["scripts/perf/pragma-probe.ts", "measures SQLite PRAGMA effects"],
  ["scripts/perf/db-scale.mjs", "materialises a SQLite benchmark database"],
  ["scripts/perf/boot-probe.ts", "SQLite boot timing probe"],
  ["scripts/perf/floor-probe.ts", "SQLite HTTP floor probe"],
  ["scripts/verify-postgres-sql.mjs", "this gate (contains the pattern table itself)"],
]);
const sqliteOnlyPrefixes = [
  ["apps/api/src/store/schema/", "SQLite DDL"],
];

const sqlLooksLike = /\b(SELECT|INSERT\s+INTO|INSERT\s+OR|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+(TABLE|INDEX|UNIQUE|VIEW|TRIGGER|VIRTUAL)|ALTER\s+TABLE|DROP\s+(TABLE|INDEX|VIEW)|WITH\s+\w+\s+AS|PRAGMA|REINDEX|VACUUM|ANALYZE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b/i;

/** Constructs PostgreSQL rejects outright. */
const fatalPatterns = [
  [/\bPRAGMA\b/i, "PRAGMA is SQLite-only"],
  [/\bINSERT\s+OR\s+(REPLACE|IGNORE|ABORT|FAIL|ROLLBACK)\b/i, "INSERT OR ... is SQLite-only (use ON CONFLICT)"],
  [/\bREPLACE\s+INTO\b/i, "REPLACE INTO is SQLite-only (use INSERT ... ON CONFLICT)"],
  [/\bINDEXED\s+BY\b/i, "INDEXED BY is SQLite-only"],
  [/\bsqlite_master\b|\bsqlite_schema\b|\bpragma_table/i, "sqlite_master is SQLite-only (use information_schema / to_regclass)"],
  [/\browid\b/i, "rowid is SQLite-only (use an explicit identity column)"],
  [/\bAUTOINCREMENT\b/i, "AUTOINCREMENT is SQLite-only (use GENERATED ... AS IDENTITY)"],
  [/\bLIMIT\s+-\s*\d/i, "negative LIMIT is SQLite-only (PostgreSQL rejects LIMIT -1; use no LIMIT)"],
  [/\bIFNULL\s*\(/i, "IFNULL is SQLite-only (use COALESCE)"],
  [/\bIIF\s*\(/i, "IIF is SQLite-only (use CASE)"],
  [/\bGROUP_CONCAT\s*\(/i, "GROUP_CONCAT is SQLite-only (use string_agg)"],
  [/\bTOTAL\s*\(/i, "total() is SQLite-only (use COALESCE(SUM(...), 0))"],
  [/\bjson_valid\s*\(/i, "json_valid() is SQLite-only (use IS JSON / jsonb_typeof)"],
  [/\bjson_each\s*\(/i, "json_each() is SQLite-only (use jsonb_array_elements)"],
  [/\bjson_extract\s*\(/i, "json_extract() is SQLite-only (use ->>)"],
  [/\bjson_group_array\s*\(/i, "json_group_array() is SQLite-only (use jsonb_agg)"],
  [/\bjson_type\s*\(/i, "json_type() is SQLite-only (use jsonb_typeof)"],
  [/\bstrftime\s*\(/i, "strftime() is SQLite-only"],
  [/\bjulianday\s*\(/i, "julianday() is SQLite-only"],
  [/\bdatetime\s*\(\s*'now'\s*\)/i, "datetime('now') is SQLite-only (use now() / CURRENT_TIMESTAMP)"],
  [/\bdate\s*\(\s*'now'\s*\)/i, "date('now') is SQLite-only (use CURRENT_DATE)"],
  [/\blast_insert_rowid\s*\(/i, "last_insert_rowid() is SQLite-only (use RETURNING)"],
  [/\btotal_changes\s*\(/i, "total_changes() is SQLite-only"],
  [/\bATTACH\s+DATABASE\b/i, "ATTACH DATABASE is SQLite-only"],
  [/\bCREATE\s+VIRTUAL\s+TABLE\b/i, "virtual tables (FTS5) do not exist on PostgreSQL"],
  [/\bUSING\s+fts5\b/i, "FTS5 does not exist on PostgreSQL (use to_tsvector)"],
  [/\bbm25\s*\(/i, "bm25() is FTS5-only (use ts_rank)"],
  [/\bMATCH\s+\?/i, "SQLite MATCH operator is FTS-only (use @@ with to_tsquery)"],
];

/** Valid SQL whose PostgreSQL behaviour differs, or which cannot use an index. */
const hazardPatterns = [
  [/\bLIKE\s+'%[^']*%'/i, "leading-wildcard LIKE cannot use a B-tree index"],
  [/\bLIKE\s+'[^']*'/i, "SQLite LIKE folds ASCII case, PostgreSQL LIKE does not (use ILIKE for case-insensitive matching)"],
  [/\bCOALESCE\s*\(\s*[\w.]+\s*,\s*[^)]*\)\s*=\s*COALESCE\s*\(/i, "COALESCE(col, x) = COALESCE(col, x) is not sargable"],
  [/\bNOT\s+IN\s*\(\s*SELECT\b/i, "NOT IN (SELECT ...) cannot use an anti-join and breaks on NULLs (use NOT EXISTS)"],
];

/** Style/bandwidth notes, reported only with --verbose. */
const stylePatterns = [
  [/\bSELECT\s+\*/i, "SELECT * pulls every column over the wire; list the columns a read path needs"],
];

/** `f(col)` / `f(col, ...)` in a predicate: the expression index is missing. */
const wrappedColumnPattern = /\b(LOWER|UPPER|TRIM|CAST|COALESCE|REPLACE|SUBSTR|SUBSTRING|DATE|STRFTIME|JSON_EXTRACT)\s*\(\s*([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)\s*[,)]/gi;

const wrappersWhitelistedOnPostgres = new Set(["LOWER", "UPPER"]);

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (skipDir.has(name)) continue;
    const full = join(dir, name);
    const stats = statSync(full);
    if (stats.isDirectory()) yield* walk(full);
    else if (/\.(ts|mjs|js)$/.test(name) && !name.endsWith(".d.ts")) yield full;
  }
}

function sqliteOnlyReason(rel) {
  if (rel.endsWith(".test.ts") || rel.endsWith(".test.mjs")) return "test suite (SQLite in-memory fixtures)";
  const exact = sqliteOnlyModules.get(rel);
  if (exact) return exact;
  for (const [prefix, reason] of sqliteOnlyPrefixes) if (rel.startsWith(prefix)) return reason;
  return null;
}

function importsNodeSqlite(source) {
  return /from\s+["']node:sqlite["']/.test(source);
}

/** Does the condition of a guard look like a PostgreSQL/SQLite discriminator? */
function isDialectCondition(text) {
  return text.includes('dialect') || text.includes("usesPostgresSchema");
}

/**
 * Which dialect does this node run under?
 *  - "sqlite-only": inside a SQLite module / known SQLite branch.
 *  - "postgres": a sure PostgreSQL branch, or after a `if (isPostgres) return;` guard.
 *  - "unknown": shared code with no discriminator -> must be dialect-neutral.
 */
function dialectContext(node) {
  let current = node;
  while (current) {
    const parent = current.parent;
    if (!parent) return "unknown";
    if (ts.isConditionalExpression(parent) && isDialectCondition(parent.condition.getText())) {
      const inTrue = current === parent.whenTrue;
      const inFalse = current === parent.whenFalse;
      if (!inTrue && !inFalse) return "unknown";
      const postgresIsTrue = !/dialect\s*!==|dialect\s*!=/.test(parent.condition.getText());
      return postgresIsTrue === inTrue ? "postgres" : "sqlite-only";
    }
    if (ts.isIfStatement(parent) && isDialectCondition(parent.expression.getText())) {
      const postgresIsTrue = !/dialect\s*!==|dialect\s*!=/.test(parent.expression.getText());
      if (current === parent.thenStatement) {
        // `if (usesPostgresSchema(db)) return;` — the branch itself is not SQL.
        return postgresIsTrue ? "postgres" : "sqlite-only";
      }
      if (current === parent.elseStatement) return postgresIsTrue ? "sqlite-only" : "postgres";
    }
    // Sibling guard: `if (usesPostgresSchema(db)) return;` earlier in the block.
    if (ts.isBlock(parent) && ts.isFunctionLike(parent.parent)) {
      for (const statement of parent.statements) {
        if (statement === current) break;
        if (!ts.isIfStatement(statement) || statement.elseStatement) continue;
        if (!isDialectCondition(statement.expression.getText())) continue;
        const body = statement.thenStatement;
        const exits = ts.isReturnStatement(body) || ts.isThrowStatement(body)
          || (ts.isBlock(body) && body.statements.some((inner) => ts.isReturnStatement(inner) || ts.isThrowStatement(inner)));
        if (!exits) continue;
        const postgresIsTrue = !/dialect\s*!==|dialect\s*!=/.test(statement.expression.getText());
        // Everything after `if (postgres) return;` is SQLite-only, and the reverse.
        return postgresIsTrue ? "sqlite-only" : "postgres";
      }
    }
    current = parent;
  }
  return "unknown";
}

function sqlText(node) {
  if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isStringLiteral(node)) return node.text;
  let text = node.head.text;
  for (const span of node.templateSpans) {
    text += " NULL";
    text += span.literal.text;
  }
  return text;
}

const findings = [];
const roundTrips = [];
let scannedFiles = 0;
let scannedStatements = 0;

/**
 * Statements executed once per row/array element. On SQLite that is nearly free;
 * on the PostgreSQL facade every `prepare()` is a worker round trip, so a loop
 * over N rows costs N round trips. Reported as a hazard with the enclosing loop
 * line so the fix (batch the writes) is obvious.
 *
 * `parent.statement === current` matters: `for (const row of db.prepare(sql).all())`
 * runs the statement once, before iterating.
 */
function enclosingLoop(node) {
  let current = node;
  while (current) {
    const parent = current.parent;
    if (!parent) return null;
    if (ts.isForStatement(parent)) {
      // `for (let offset = 0; offset < n; offset += CHUNK)` is the batching
      // pattern we want, not the row-by-row pattern we are hunting.
      if (!parent.incrementor && parent.statement === current) return parent;
    } else if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)
      || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) {
      if (parent.statement === current) return parent;
    }
    if (ts.isCallExpression(parent)) {
      const callee = parent.expression.getText();
      // Only the callback body runs per element; `[...].map(fn)` as the receiver
      // of another call is not a loop.
      if (/(\.forEach|\.map)$/.test(callee) && parent.arguments.includes(current)) return parent;
    }
    current = parent;
  }
  return null;
}

for (const scanRoot of scanRoots) {
  for (const file of walk(join(root, scanRoot))) {
    const rel = relative(root, file).split(sep).join("/");
    const source = readFileSync(file, "utf8");
    if (!/select|insert|update|delete|pragma|create table/i.test(source)) continue;
    scannedFiles += 1;
    const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
    const moduleReason = sqliteOnlyReason(rel) ?? (importsNodeSqlite(source) ? "imports node:sqlite" : null);

    const visit = (node) => {
      const isLiteral = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node);
      if (isLiteral) {
        const text = sqlText(node);
        if (sqlLooksLike.test(text)) {
          scannedStatements += 1;
          const context = moduleReason ? "sqlite-only" : dialectContext(node);
          const line = parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1;
          const sql = text.replace(/\s+/g, " ").trim();
          const record = (severity, rule, message) => findings.push({ severity, file: rel, line, rule, message, context, sql: sql.slice(0, 240) });

          for (const [pattern, message] of fatalPatterns) {
            if (pattern.test(sql)) {
              // A SQLite-only construct in shared code is a defect: it is
              // reachable from PostgreSQL unless an explicit branch says no.
              record(context === "sqlite-only" ? "info" : "error", "sqlite-only-syntax", message);
              break;
            }
          }
          if (context !== "sqlite-only") {
            for (const [pattern, message] of hazardPatterns) {
              if (!pattern.test(sql)) continue;
              if (/\bILIKE\b/i.test(sql) && message.includes("ILIKE")) continue;
              record("warn", "postgres-hazard", message);
            }
            for (const [pattern, message] of stylePatterns) {
              if (pattern.test(sql)) record("style", "bandwidth", message);
            }
            if (/\b(WHERE|AND|OR|JOIN)\b/i.test(sql)) {
              const seen = new Set();
              for (const match of sql.matchAll(wrappedColumnPattern)) {
                const [expression, fn, column] = match;
                if (wrappersWhitelistedOnPostgres.has(fn.toUpperCase())) continue;
                if (seen.has(expression)) continue;
                seen.add(expression);
                record("warn", "non-sargable", `${fn}(...) on column "${column}" in a predicate cannot use a plain index unless a matching expression index exists`);
              }
            }
            const loop = enclosingLoop(node);
            if (loop) {
              const loopLine = parsed.getLineAndCharacterOfPosition(loop.getStart(parsed)).line + 1;
              roundTrips.push({ file: rel, line, loopLine });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(parsed);
  }
}

const errors = findings.filter((item) => item.severity === "error");
const warns = findings.filter((item) => item.severity === "warn");
const infos = findings.filter((item) => item.severity === "info");
const styles = findings.filter((item) => item.severity === "style");

function groupByFile(items) {
  const map = new Map();
  for (const item of items) {
    map.set(item.file, [...(map.get(item.file) ?? []), item]);
  }
  return [...map.entries()].sort((a, b) => b[1].length - a[1].length);
}

console.log(`Scanned ${scannedFiles} files / ${scannedStatements} SQL statements`);
console.log(`errors: ${errors.length}   warnings: ${warns.length}   sqlite-confined: ${infos.length}   style notes: ${styles.length}`);

if (errors.length) {
  console.log("\n== ERRORS: SQLite-only SQL reachable from PostgreSQL ==");
  for (const [file, items] of groupByFile(errors)) {
    console.log(`\n${file}`);
    for (const item of items) console.log(`  :${item.line}  ${item.message}\n      ${item.sql}`);
  }
} else {
  console.log("\nNo SQLite-only SQL reachable from the PostgreSQL path.");
}

if (warns.length && !errorsOnly) {
  const byFile = groupByFile(warns).slice(0, verbose ? undefined : 12);
  console.log(`\n== WARNINGS: PostgreSQL hazards (${warns.length}) ==`);
  for (const [file, items] of byFile) {
    console.log(`\n${file}  (${items.length})`);
    for (const item of items.slice(0, verbose ? undefined : 6)) console.log(`  :${item.line}  ${item.message}`);
    if (!verbose && items.length > 6) console.log(`  … ${items.length - 6} more (use --verbose)`);
  }
}

if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify({ scannedFiles, scannedStatements, roundTrips, findings }, null, 2));
  console.log(`\nWrote ${jsonOut}`);
}

if (verbose && styles.length) {
  for (const [file, items] of groupByFile(styles)) console.log(`${file}: ${items.length} SELECT * site(s)`);
}

const roundTripByFile = new Map();
for (const item of roundTrips) {
  roundTripByFile.set(item.file, [...(roundTripByFile.get(item.file) ?? []), item]);
}
const roundTripSites = roundTrips.length;
console.log(`\n== ROUND-TRIP HAZARD: ${roundTripSites} statement(s) prepared inside a loop ==`);
if (roundTripSites === 0) {
  console.log("No per-row statements: every loop is set-based.");
} else {
  console.log("Each of these is one worker round trip per iteration on PostgreSQL (near-free on SQLite).");
  for (const [file, items] of [...roundTripByFile.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const loops = [...new Set(items.map((item) => item.loopLine))];
    console.log(`  ${file}: ${items.length} statement(s) in loop(s) at line(s) ${loops.join(", ")}`);
  }
}

process.exitCode = errors.length > 0 ? 1 : 0;
