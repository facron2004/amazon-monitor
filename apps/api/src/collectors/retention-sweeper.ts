export interface RetentionSweeperOptions {
  logDays: number;
  screenshotDays: number;
  /** 0 disables the periodic sweep entirely. */
  intervalMs: number;
  pruneLogs: (days: number) => number;
  pruneScreenshots: (days: number) => Promise<{ deleted: number; freedBytes: number }>;
  onResult?: (result: { deletedLogs: number; deletedScreenshots: number; freedBytes: number }) => void;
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

  const sweep = async (): Promise<void> => {
    try {
      const deletedScreenshots = await options.pruneScreenshots(options.screenshotDays);
      const deletedLogs = options.pruneLogs(options.logDays);
      options.onResult?.({
        deletedLogs,
        deletedScreenshots: deletedScreenshots.deleted,
        freedBytes: deletedScreenshots.freedBytes
      });
    } catch (error) {
      options.onError?.(error);
    }
  };

  void sweep();
  const timer = setInterval(() => {
    void sweep();
  }, options.intervalMs);
  timer.unref?.();

  return () => {
    clearInterval(timer);
  };
}
