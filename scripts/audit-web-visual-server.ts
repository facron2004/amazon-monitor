import { createApiApp } from "../apps/api/src/server.js";
import { openAppStoreHandle } from "../apps/api/src/store.js";

// Visual audits intentionally exercise the UI against an isolated SQLite snapshot.
// They must not enter the production PostgreSQL-only service bootstrap.
const port = Number(process.env.PORT ?? 4000);
const handle = openAppStoreHandle(process.env.DB_PATH);
const app = createApiApp(handle.store);
const server = app.listen(port, "127.0.0.1", () => {
  console.log(`Visual audit API listening on http://127.0.0.1:${port}`);
});

async function shutdown(): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  handle.checkpoint();
  handle.close();
}

process.once("SIGTERM", () => { void shutdown().finally(() => process.exit(0)); });
process.once("SIGINT", () => { void shutdown().finally(() => process.exit(0)); });
