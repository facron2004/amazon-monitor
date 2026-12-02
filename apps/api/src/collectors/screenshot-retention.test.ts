import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pruneOldCollectorScreenshots } from "./screenshot-retention.js";

const NOW = Date.parse("2026-12-02T00:00:00.000Z");
let dir: string | null = null;

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

async function fixture(files: Array<{ name: string; ageDays: number; size: number }>): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), "collector-shots-"));
  for (const file of files) {
    const filePath = join(dir, file.name);
    await writeFile(filePath, "x".repeat(file.size));
    const time = (NOW - file.ageDays * 86_400_000) / 1000;
    await utimes(filePath, time, time);
  }
  return dir;
}

describe("pruneOldCollectorScreenshots", () => {
  it("deletes only files older than the window and reports freed bytes", async () => {
    const directory = await fixture([
      { name: "old.png", ageDays: 30, size: 10 },
      { name: "new.png", ageDays: 1, size: 20 }
    ]);

    const result = await pruneOldCollectorScreenshots(14, { now: NOW, directory });

    expect(result).toEqual({ deleted: 1, freedBytes: 10 });
    await expect(stat(join(directory, "old.png"))).rejects.toThrow();
    expect((await stat(join(directory, "new.png"))).size).toBe(20);
  });

  it("tolerates a missing directory", async () => {
    const missing = join(tmpdir(), "collector-shots-missing");
    await expect(pruneOldCollectorScreenshots(14, { now: NOW, directory: missing })).resolves.toEqual({
      deleted: 0,
      freedBytes: 0
    });
  });

  it("clamps the window to at least one day", async () => {
    const directory = await fixture([{ name: "old.png", ageDays: 3, size: 5 }]);
    const result = await pruneOldCollectorScreenshots(0, { now: NOW, directory });
    // 0 clamps to one day, so a three-day-old file is still removed.
    expect(result).toEqual({ deleted: 1, freedBytes: 5 });
  });
});
