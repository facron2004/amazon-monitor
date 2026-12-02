import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

export interface ScreenshotPruneResult {
  deleted: number;
  freedBytes: number;
}

/**
 * Delete collector screenshots older than the retention window.
 *
 * Screenshots are diagnostics captured on blocks/parse failures; they are useful
 * for a short while and then only take disk. Missing directories are treated as
 * "nothing to clean" so the route stays safe on fresh installs.
 */
export async function pruneOldCollectorScreenshots(
  days: number,
  options: { now?: number; directory?: string } = {}
): Promise<ScreenshotPruneResult> {
  const clampedDays = Math.min(3650, Math.max(1, Math.floor(days)));
  const now = options.now ?? Date.now();
  const cutoff = now - clampedDays * 86_400_000;
  const directory = options.directory ?? join(process.cwd(), "data", "collector-screenshots");

  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return { deleted: 0, freedBytes: 0 };
  }

  const result: ScreenshotPruneResult = { deleted: 0, freedBytes: 0 };
  for (const name of names) {
    const filePath = join(directory, name);
    const info = await stat(filePath).catch(() => null);
    if (!info?.isFile() || info.mtimeMs >= cutoff) continue;
    try {
      await unlink(filePath);
    } catch {
      continue;
    }
    result.deleted += 1;
    result.freedBytes += info.size;
  }
  return result;
}
