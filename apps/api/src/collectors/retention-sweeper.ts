export interface RetentionSweeperOptions {
  logDays: number;
  screenshotDays: number;
  /** 0 disables the periodic sweep entirely. */
  intervalMs: number;
  pruneLogs: (days: number) => number;
  pruneScreenshots: (days: number) => Promise<{ deleted: number; freedBytes: number }>;
  /** 0 keeps every SERP snapshot; >0 deletes rows older than the window. */
  snapshotDays?: number;
  /** 0 keeps every category BSR snapshot. */
  categorySnapshotDays?: number;
  pruneSnapshots?: (days: number) => number;
  pruneCategorySnapshots?: (days: number) => number;
  onResult?: (result: {
    deletedLogs: number;
    deletedScreenshots: number;
    freedBytes: number;
    deletedSnapshots?: number;
    deletedCategorySnapshots?: number;
  }) => void;
  onError?: (error: unknown) => void;
}

/**
 * Periodically drop retention-expired execution logs and diagnostic screenshots.
 *
 * Runs once at startup (a long-idle deployment still gets cleaned) and then on an
 * unref'd interval so it never keeps the process alive. Every failure is reported
 * through `onError` and never interrupts the collection worker.
 */
export function startRetentionSweeper(options: RetentionSweeperOptions): () => void {
  if (options.intervalMs <= 0) return () => undefined;
  let stopped = false;

  const sweep = async (): Promise<void> => {
    try {
      const deletedScreenshots = await options.pruneScreenshots(options.screenshotDays);
      if (stopped) return;
      const deletedLogs = options.pruneLogs(options.logDays);
      const deletedSnapshots =
        options.pruneSnapshots && (options.snapshotDays ?? 0) > 0
          ? options.pruneSnapshots(options.snapshotDays ?? 0)
          : 0;
      const deletedCategorySnapshots =
        options.pruneCategorySnapshots && (options.categorySnapshotDays ?? 0) > 0
          ? options.pruneCategorySnapshots(options.categorySnapshotDays ?? 0)
          : 0;
      options.onResult?.({
        deletedLogs,
        deletedScreenshots: deletedScreenshots.deleted,
        freedBytes: deletedScreenshots.freedBytes,
        ...(deletedSnapshots > 0 ? { deletedSnapshots } : {}),
        ...(deletedCategorySnapshots > 0 ? { deletedCategorySnapshots } : {})
      });
    } catch (error) {
      if (!stopped) options.onError?.(error);
    }
  };

  void sweep();
  const timer = setInterval(() => {
    void sweep();
  }, options.intervalMs);
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
