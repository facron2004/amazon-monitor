import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { columns, identifier, listTables, postgresSchema, type Column } from "./postgres-migration-schema.js";

const copyEscapes: Record<string, string> = {
  "\\": "\\\\",
  "\t": "\\t",
  "\n": "\\n",
  "\r": "\\r",
};

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function copyValue(value: SQLOutputValue, column: Column): string {
  if (value === null) return "\\N";
  if (column.type === "BLOB" && value instanceof Uint8Array) return "\\\\x" + Buffer.from(value).toString("hex");
  if (column.type === "INTEGER" && typeof value === "bigint") return String(value);
  if (column.type === "REAL" && (typeof value === "number" || typeof value === "bigint")) return String(value);
  if (column.type !== "TEXT" || !(value instanceof Uint8Array)) {
    throw new Error(`Unexpected SQLite storage type in column ${column.name}`);
  }
  const text = utf8.decode(value);
  if (text.includes("\0")) throw new Error("PostgreSQL text cannot store NUL bytes");
  return text.replace(/[\\\t\n\r]/g, (char) => copyEscapes[char]!);
}

export function* migrationSql(sourcePath: string, schemaName: string): Generator<string> {
  const schema = identifier(schemaName);
  const postgres = postgresSchema();
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    source.exec("BEGIN");
    if (source.prepare("PRAGMA encoding").get()?.encoding !== "UTF-8") {
      throw new Error("Expected an Amazon Monitor database encoded in UTF-8");
    }
    const sourceTables = new Set(listTables(source).map((table) => table.name));
    if (!sourceTables.has("amazon_schema_metadata") || !sourceTables.has("amazon_keyword_monitor")) {
      throw new Error("The input is not an initialized Amazon Monitor database");
    }
    const unexpected = [...sourceTables].filter((name) => !postgres.tables.some((table) => table.name === name));
    if (unexpected.length) throw new Error(`Unmapped SQLite tables: ${unexpected.join(", ")}`);
    const integrity = source.prepare("PRAGMA quick_check").all();
    if (integrity.length !== 1 || integrity[0]?.quick_check !== "ok") {
      throw new Error("SQLite quick_check failed");
    }
    if (source.prepare("PRAGMA foreign_key_check").get()) {
      throw new Error("SQLite contains invalid foreign keys");
    }

    const sequenceRows = source.prepare("SELECT name, seq FROM sqlite_sequence");
    sequenceRows.setReadBigInts(true);
    const savedSequences = new Map(
      (sequenceRows.all() as Array<{ name: string; seq: bigint }>)
        .map(({ name, seq }) => [name, seq]),
    );
    const importedCounts = new Map<string, bigint>();
    const sequences: string[] = [];

    yield `\\set ON_ERROR_STOP on\nBEGIN;\nSET LOCAL client_encoding = 'UTF8';\nSET LOCAL standard_conforming_strings = on;\nCREATE SCHEMA ${schema};\nSET LOCAL search_path TO ${schema}, pg_catalog;\n`;
    for (const table of postgres.tables) {
      yield table.create + "\n";
      let count = 0n;
      if (sourceTables.has(table.name)) {
        const tableName = identifier(table.name);
        const sourceColumns = columns(source, table.name);
        const extraColumns = sourceColumns.filter((column) => !table.columnNames.has(column.name));
        if (extraColumns.length) {
          throw new Error(`Unmapped SQLite columns in ${table.name}: ${extraColumns.map((column) => column.name).join(", ")}`);
        }

        const columnList = sourceColumns.map((column) => identifier(column.name)).join(", ");
        // node:sqlite truncates TEXT at an embedded NUL. Decode the stored bytes
        // ourselves so malformed or unsupported text aborts the entire import.
        const selectList = sourceColumns.map((column) => {
          const name = identifier(column.name);
          return column.type === "TEXT"
            ? `CASE typeof(${name}) WHEN 'text' THEN CAST(${name} AS BLOB) WHEN 'null' THEN NULL ELSE 1 END AS ${name}`
            : name;
        }).join(", ");
        const rows = source.prepare(`SELECT ${selectList} FROM ${tableName}`);
        rows.setReadBigInts(true);
        yield `COPY ${tableName} (${columnList}) FROM STDIN;\n`;
        try {
          for (const row of rows.iterate()) {
            yield sourceColumns.map((column) => copyValue(row[column.name]!, column)).join("\t") + "\n";
            count++;
          }
        } catch (error) {
          throw new Error(`Cannot export SQLite table ${table.name} at row ${count + 1n}`, { cause: error });
        }
        yield "\\.\n";
        if (table.identity) {
          const max = source.prepare(`SELECT MAX(${identifier(table.identity)}) AS max_id FROM ${tableName}`);
          max.setReadBigInts(true);
          const maxId = (max.get()?.max_id as bigint | null) ?? 0n;
          const lastIssued = savedSequences.get(table.name) ?? 0n;
          const nextId = (lastIssued > maxId ? lastIssued : maxId) + 1n;
          sequences.push(`ALTER TABLE ${tableName} ALTER COLUMN ${identifier(table.identity)} RESTART WITH ${nextId};`);
        }
      }
      importedCounts.set(table.name, count);
    }

    yield postgres.indexes.join("\n") + "\n";
    yield postgres.references.join("\n") + "\n";
    yield sequences.join("\n") + "\n";
    yield "DO $verify$ BEGIN\n";
    for (const [name, count] of importedCounts) {
      yield `  IF (SELECT COUNT(*) FROM ${identifier(name)}) <> ${count} THEN RAISE EXCEPTION 'Row count differs for ${name}'; END IF;\n`;
    }
    yield "END $verify$;\n";
    for (const name of importedCounts.keys()) yield `ANALYZE ${identifier(name)};\n`;
    source.exec("COMMIT");
    yield "COMMIT;\n";
    const total = [...importedCounts.values()].reduce((sum, count) => sum + count, 0n);
    yield `SELECT '${schemaName}' AS imported_schema, ${importedCounts.size} AS tables, ${total} AS imported_rows;\n`;
  } finally {
    source.close();
  }
}

async function main(): Promise<void> {
  const [sourcePath, schemaName, extra] = process.argv.slice(2);
  if (!sourcePath || !schemaName || extra) {
    throw new Error("Usage: npm run migrate:db:postgres -- <source.sqlite> <new_schema>");
  }
  if (!process.env.PGDATABASE?.trim()) {
    throw new Error("Set PGDATABASE to the intended PostgreSQL database");
  }

  const psql = spawn("psql", ["-X", "-q", "-w", "--file", "-"], {
    stdio: ["pipe", "inherit", "inherit"],
  });
  const exit = new Promise<void>((resolve, reject) => {
    psql.once("error", reject);
    psql.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`psql exited with status ${code}`));
    });
  });
  await Promise.all([exit, pipeline(Readable.from(migrationSql(sourcePath, schemaName)), psql.stdin)]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
