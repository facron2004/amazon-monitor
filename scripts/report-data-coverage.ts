import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { createDataCoverageStore } from "../apps/api/src/store/data-coverage-store.js";
import { buildDataCoverageReport, dataCoverageQuerySchema } from "../apps/api/src/services/data-coverage-service.js";

try {
  const { values } = parseArgs({ options: {
    db: { type: "string" }, "org-id": { type: "string" }, from: { type: "string" }, to: { type: "string" },
    marketplace: { type: "string" }, asins: { type: "string" }, "category-id": { type: "string" },
    "source-type": { type: "string" }, limit: { type: "string" }, offset: { type: "string" },
  }, strict: true });
  const dbPath = z.string().min(1).parse(values.db);
  const orgId = z.coerce.number().int().positive().parse(values["org-id"]);
  const query = dataCoverageQuerySchema.parse({ from: values.from, to: values.to, marketplace: values.marketplace,
    asins: values.asins?.split(","), categoryId: values["category-id"], reviewSourceType: values["source-type"],
    limit: values.limit, offset: values.offset });
  // Do not use openDatabase/openAppStore: both configure or migrate the business database.
  const db = new DatabaseSync(resolve(dbPath), { readOnly: true });
  try {
    const report = buildDataCoverageReport(createDataCoverageStore(db), { ...query, orgId });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally { db.close(); }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : "Coverage report failed"}\n`);
  process.stderr.write("Usage: npm run data:coverage -- --db <existing.sqlite> --org-id <id> --from YYYY-MM-DD --to YYYY-MM-DD [--marketplace amazon.com] [--asins ASIN1,ASIN2] [--source-type authorized_import|synthetic] [--limit 50] [--offset 0]\n");
  process.exitCode = 1;
}
