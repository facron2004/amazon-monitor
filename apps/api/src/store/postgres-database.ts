import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import type { StoreDatabase, StoreRow, StoreStatement, StoreValue } from "./store-database.js";

type QueryResult = { rows: StoreRow[]; changes: number };
type QueryReply = QueryResult | { error: { message: string; code?: string; constraint?: string } };

export function postgresParameters(sql: string): string {
  let index = 0;
  return sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|\?/g,
    (token) => token === "?" ? `$${++index}` : token);
}

// The existing Store API is synchronous. One database thread and connection
// per handle preserve its call and transaction boundaries across API and Worker.
export class PostgresDatabase implements StoreDatabase {
  readonly dialect = "postgres";
  private readonly port;
  private readonly worker;
  private readonly generatedIdTables = new Set<string>();
  private depth = 0;
  private closed = false;

  constructor(connectionString?: string) {
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.worker = new Worker(new URL("./postgres-query-worker.mjs", import.meta.url), {
      execArgv: [],
      workerData: { port: port2, connectionString },
      transferList: [port2],
    });
    this.worker.unref();
    this.port.unref();
  }

  loadIdColumns(): void {
    const rows = this.prepare(`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND column_name = 'id' AND data_type = 'bigint'
    `).all();
    for (const row of rows) this.generatedIdTables.add(String(row.table_name));
  }

  prepare(sql: string): StoreStatement {
    const query = postgresParameters(sql);
    const aliases = new Map(
      [...query.matchAll(/\bAS\s+([a-z][a-zA-Z0-9_]*[A-Z][a-zA-Z0-9_]*)\b/g)]
        .map((match) => [match[1]!.toLowerCase(), match[1]!]),
    );
    const read = (values: StoreValue[]): StoreRow[] => {
      const { rows } = this.query(query, values);
      return aliases.size === 0 ? rows : rows.map((row) => Object.fromEntries(
        Object.entries(row).map(([name, value]) => [aliases.get(name) ?? name, value]),
      ));
    };
    const insert = /^\s*INSERT\s+INTO\s+([a-z_][a-z0-9_]*)\b/i.exec(query);
    const hasGeneratedId = insert && this.generatedIdTables.has(insert[1]!.toLowerCase());
    const write = hasGeneratedId && !/\bRETURNING\b/i.test(query)
      ? query.trimEnd().replace(/;$/, "") + " RETURNING id"
      : query;
    return {
      all: (...values) => read(values),
      get: (...values) => read(values)[0],
      run: (...values) => {
        const { rows, changes } = this.query(write, values);
        const id = rows[0]?.id;
        return { changes, lastInsertRowid: typeof id === "number" ? id : 0 };
      },
    };
  }

  exec(sql: string): void {
    this.query(sql, []);
  }

  transaction(work: () => void): void {
    const level = this.depth;
    const savepoint = `store_${level}`;
    this.exec(level ? `SAVEPOINT ${savepoint}` : "BEGIN");
    this.depth++;
    try {
      work();
      this.exec(level ? `RELEASE SAVEPOINT ${savepoint}` : "COMMIT");
    } catch (error) {
      if (!this.closed) {
        if (level) {
          this.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          this.exec(`RELEASE SAVEPOINT ${savepoint}`);
        } else {
          this.exec("ROLLBACK");
        }
      }
      throw error;
    } finally {
      this.depth--;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.port.close();
    void this.worker.terminate();
  }

  private query(sql: string, values: StoreValue[]): QueryResult {
    if (this.closed) throw new Error("PostgreSQL connection is closed");
    const signal = new Int32Array(new SharedArrayBuffer(4));
    this.port.postMessage({
      signal,
      sql,
      values: values.map((value) => value instanceof Uint8Array ? Buffer.from(value) : value),
    });
    if (Atomics.wait(signal, 0, 0, 45_000) === "timed-out") {
      this.close();
      throw new Error("PostgreSQL database thread timed out");
    }
    const reply = receiveMessageOnPort(this.port)?.message as QueryReply | undefined;
    if (!reply) throw new Error("PostgreSQL database thread did not return a result");
    if ("error" in reply) {
      throw Object.assign(new Error(reply.error.message), {
        code: reply.error.code,
        constraint: reply.error.constraint,
      });
    }
    return reply;
  }
}
