#!/usr/bin/env node
// Exit 0 when a real login + trivial query against the service PostgreSQL works.
// Used by scripts/start-dev.ps1 to tell "the port is open" apart from "the
// database is usable": WSL2 publishes the forwarded port while PostgreSQL is
// still booting, so a bare TCP probe can hand the API a server that accepts the
// socket but never finishes the startup handshake.
//
// Reads the same configuration as the API (DATABASE_URL or PG* variables,
// including PGPASSFILE / PGPASSWORD) from the environment.
import pg from "pg";

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL?.trim() || undefined,
  connectionTimeoutMillis: 5000,
  statement_timeout: 5000,
});

let settled = false;
function finish(code, message) {
  if (settled) return;
  settled = true;
  if (message) console.error(`postgres check failed: ${message}`);
  try { client.end().catch(() => {}); } catch {}
  process.exit(code);
}

const watchdog = setTimeout(() => finish(2, "timeout"), 12000);
watchdog.unref();

try {
  await client.connect();
  await client.query("select 1");
  finish(0);
} catch (error) {
  finish(1, error instanceof Error ? error.message : String(error));
}
