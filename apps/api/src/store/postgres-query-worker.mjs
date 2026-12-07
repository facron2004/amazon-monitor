import { workerData } from "node:worker_threads";
import pg from "pg";

const { port, connectionString } = workerData;
const { Client, types } = pg;

types.setTypeParser(types.builtins.INT8, (value) => {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new RangeError("Database integer exceeds the safe number range");
  return result;
});
types.setTypeParser(types.builtins.NUMERIC, Number);

const client = new Client({
  connectionString,
  connectionTimeoutMillis: 10_000,
  statement_timeout: 30_000,
  idle_in_transaction_session_timeout: 60_000,
});

let connectionError;
client.on("error", (error) => { connectionError = error; });
const connected = client.connect().then(
  () => null,
  (error) => error,
);

port.on("message", async ({ signal, sql, values }) => {
  try {
    const error = (await connected) ?? connectionError;
    if (error) throw error;
    const result = await client.query(sql, values);
    const last = Array.isArray(result) ? result.at(-1) : result;
    port.postMessage({ rows: last?.rows ?? [], changes: last?.rowCount ?? 0 });
  } catch (error) {
    port.postMessage({ error: { message: error.message, code: error.code, constraint: error.constraint } });
  } finally {
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  }
});
