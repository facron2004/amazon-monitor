import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { initSchema } from "../apps/api/src/store/db.js";
import { migrationSql } from "./migrate-sqlite-to-postgres.js";

function withSource(test: (db: DatabaseSync, path: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "amazon-monitor-postgres-"));
  const path = join(directory, "source.sqlite");
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode = MEMORY");
    initSchema(db);
    test(db, path);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

it("preserves signed 64-bit IDs and a deleted row's identity high-water mark", () => {
  withSource((db, path) => {
    const insert = db.prepare("INSERT INTO organizations (id, name) VALUES (?, ?)");
    insert.run(9007199254740993n, "含\\N和\t制表\n换行");
    insert.run(9007199254740999n, "Deleted");
    db.prepare("DELETE FROM organizations WHERE id = ?").run(9007199254740999n);

    const sql = [...migrationSql(path, "rehearsal")].join("");
    expect(sql).toContain("9007199254740993\t含\\\\N和\\t制表\\n换行\t");
    expect(sql).toContain('ALTER TABLE "organizations" ALTER COLUMN "id" RESTART WITH 9007199254741000;');
    expect(sql).toContain("\nCOMMIT;\n");
  });
});

it("aborts before committing when SQLite TEXT includes an embedded NUL", () => {
  withSource((db, path) => {
    db.exec("UPDATE organizations SET name = CAST(X'610062' AS TEXT)");
    const output: string[] = [];
    expect(() => {
      for (const chunk of migrationSql(path, "rehearsal")) output.push(chunk);
    }).toThrow("Cannot export SQLite table organizations");
    expect(output.join("")).not.toContain("\nCOMMIT;\n");
    expect(db.prepare("SELECT hex(name) AS name FROM organizations").get()?.name).toBe("610062");
  });
});
