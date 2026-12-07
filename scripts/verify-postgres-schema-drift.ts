/**
 * Schema drift gate: is `apps/api/src/store/postgres-schema.sql` still the same
 * schema the application code expects?
 *
 * The SQLite boot path evolves through `ensureColumn` + `createTables`, while
 * PostgreSQL gets a static bootstrap file. If the static file falls behind, a
 * desktop-to-service migration silently loses columns and the queries that use
 * them fail at runtime. This script rebuilds the *expected* PostgreSQL schema
 * from the current application schema (`postgresSchema()`), applies both it and
 * the checked-in file to a live PostgreSQL instance, then diffs the catalogs.
 *
 * Usage: node --no-warnings --import tsx scripts/verify-postgres-schema-drift.ts --url <postgres://...>
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import { postgresSchema } from "./postgres-migration-schema.js";

const url = process.argv.includes("--url")
  ? process.argv[process.argv.indexOf("--url") + 1]
  : process.env.DATABASE_URL;

if (!url) {
  console.error("Pass --url postgres://... or set DATABASE_URL");
  process.exit(2);
}

const suffix = Date.now().toString(36);
const checkoutSchema = `drift_checkin_${suffix}`;
const currentSchema = `drift_current_${suffix}`;

type CatalogTable = {
  table_name: string;
  columns: string[];
  constraints: string[];
  indexes: string[];
  foreignKeys: string[];
};

async function applySchema(client: pg.Client, schema: string, statements: string[]): Promise<void> {
  await client.query(`CREATE SCHEMA "${schema}"`);
  await client.query(`SET search_path TO "${schema}", pg_catalog`);
  for (const statement of statements) {
    try {
      await client.query(statement);
    } catch (error) {
      throw new Error(`${schema}: ${(error as Error).message}\n---\n${statement.slice(0, 800)}`);
    }
  }
  await client.query("SET search_path TO public");
}

function splitStatements(sql: string): string[] {
  const withoutComments = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  return withoutComments
    .split(/;\s*\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .map((item) => (item.endsWith(";") ? item.slice(0, -1) : item));
}

async function describe(client: pg.Client, schema: string): Promise<Map<string, CatalogTable>> {
  const tables = await client.query<{ table_name: string }>(
    `select table_name from information_schema.tables
     where table_schema = $1 and table_type = 'BASE TABLE' order by table_name`,
    [schema],
  );
  const columns = await client.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
    `select table_name, column_name, data_type, is_nullable, column_default
     from information_schema.columns where table_schema = $1
     order by table_name, ordinal_position`,
    [schema],
  );
  const constraints = await client.query<{ table_name: string; constraint_name: string; constraint_type: string; definition: string }>(
    `select c.relname::text as table_name, con.conname as constraint_name, con.contype::text as constraint_type,
            pg_get_constraintdef(con.oid) as definition
     from pg_constraint con
     join pg_class c on c.oid = con.conrelid
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = $1
     order by 1, 2`,
    [schema],
  );
  const indexes = await client.query<{ table_name: string; index_name: string; definition: string }>(
    `select tablename as table_name, indexname as index_name, indexdef as definition
     from pg_indexes where schemaname = $1 order by 1, 2`,
    [schema],
  );

  const map = new Map<string, CatalogTable>();
  for (const table of tables.rows) {
    map.set(table.table_name, { table_name: table.table_name, columns: [], constraints: [], indexes: [], foreignKeys: [] });
  }
  for (const column of columns.rows) {
    const entry = map.get(column.table_name);
    if (!entry) continue;
    const defaultText = column.column_default === null ? "" : ` default ${column.column_default}`;
    entry.columns.push(`${column.column_name} ${column.data_type}${column.is_nullable === "NO" ? " not null" : ""}${defaultText}`);
  }
  for (const constraint of constraints.rows) {
    const entry = map.get(constraint.table_name);
    if (!entry) continue;
    // Constraint names and schema qualifications are generated; compare shape.
    const shape = constraint.definition
      .replace(new RegExp(`"?${schema}"?\\.`, "g"), "")
      .replace(/\s+/g, " ");
    entry.constraints.push(`${constraint.constraint_type}: ${shape}`);
    if (constraint.constraint_type === "f") entry.foreignKeys.push(shape);
  }
  for (const index of indexes.rows) {
    const entry = map.get(index.table_name);
    if (!entry) continue;
    // Schema-qualified prefixes differ per run; strip them.
    entry.indexes.push(index.definition.replace(new RegExp(`"?${schema}"?\\.`, "g"), "").replace(/^CREATE /, "create "));
  }
  return map;
}

/**
 * Column/table drift is a hard failure: a column the code writes would be
 * missing after a desktop-to-service migration. Index and constraint
 * differences are reported as warnings because the PostgreSQL bootstrap
 * deliberately adds a few (GIN full-text index, supporting unique indexes for
 * composite foreign keys) that SQLite does not need.
 */
function diff(actual: Map<string, CatalogTable>, expected: Map<string, CatalogTable>): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const name of expected.keys()) {
    if (!actual.has(name)) errors.push(`missing table: ${name}`);
  }
  for (const name of actual.keys()) {
    if (!expected.has(name)) warnings.push(`extra table in postgres-schema.sql: ${name}`);
  }
  for (const [name, expectedTable] of expected) {
    const actualTable = actual.get(name);
    if (!actualTable) continue;
    const expectedColumns = expectedTable.columns.map(columnShape);
    const actualColumns = actualTable.columns.map(columnShape);
    for (const column of expectedColumns) {
      if (!actualColumns.includes(column)) errors.push(`${name}: missing column ${column}`);
    }
    for (const column of actualColumns) {
      if (!expectedColumns.includes(column)) warnings.push(`${name}: column differs or is extra -> ${column}`);
    }
    for (const index of expectedTable.indexes) {
      if (!actualTable.indexes.includes(index)) warnings.push(`${name}: missing index ${index}`);
    }
    for (const index of actualTable.indexes) {
      if (!expectedTable.indexes.includes(index)) warnings.push(`${name}: extra index ${index}`);
    }
    for (const constraint of expectedTable.constraints) {
      if (!actualTable.constraints.includes(constraint)) warnings.push(`${name}: missing constraint ${constraint}`);
    }
    for (const constraint of actualTable.constraints) {
      if (!expectedTable.constraints.includes(constraint)) warnings.push(`${name}: extra constraint ${constraint}`);
    }
  }
  return { errors: errors.sort(), warnings: warnings.sort() };
}

/** Compare column identity and nullability; defaults legitimately differ because
 *  SQLite cannot express every PostgreSQL default. */
function columnShape(column: string): string {
  const [name, ...rest] = column.split(" ");
  const notNull = column.includes(" not null") ? "not null" : "nullable";
  const type = rest.find((token) => token !== "not" && token !== "null" && token !== "default") ?? rest[0];
  return `${name}:${type}:${notNull}`;
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const checkedIn = splitStatements(readFileSync(new URL("../apps/api/src/store/postgres-schema.sql", import.meta.url), "utf8"));
  const expected = postgresSchema();
  // Foreign keys must come last: PostgreSQL requires the referenced unique
  // index to exist before `ADD FOREIGN KEY` can bind to it.
  const expectedStatements = [
    ...expected.tables.map((table) => table.create.replace(/;$/, "")),
    ...expected.indexes.map((index) => index.replace(/;$/, "")),
    ...expected.references.map((reference) => reference.replace(/;$/, "")),
  ];
  await applySchema(client, checkoutSchema, checkedIn);
  await applySchema(client, currentSchema, expectedStatements);
  const checkedInCatalog = await describe(client, checkoutSchema);
  const expectedCatalog = await describe(client, currentSchema);
  const { errors, warnings } = diff(checkedInCatalog, expectedCatalog);
  console.log(`checked-in tables: ${checkedInCatalog.size}, expected tables: ${expectedCatalog.size}`);
  console.log(`column/table errors: ${errors.length}, index/constraint warnings: ${warnings.length}`);
  if (errors.length === 0) {
    console.log("\npostgres-schema.sql covers every table and column the application uses.");
  } else {
    console.log("\n== MISSING IN postgres-schema.sql ==");
    for (const problem of errors) console.log(`  ${problem}`);
    process.exitCode = 1;
  }
  if (warnings.length > 0 && process.argv.includes("--verbose")) {
    console.log("\n== index/constraint differences ==");
    for (const problem of warnings) console.log(`  ${problem}`);
  }
} finally {
  await client.query(`DROP SCHEMA IF EXISTS "${checkoutSchema}" CASCADE`).catch(() => undefined);
  await client.query(`DROP SCHEMA IF EXISTS "${currentSchema}" CASCADE`).catch(() => undefined);
  await client.end();
}
