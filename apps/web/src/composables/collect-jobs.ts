import { isoDate, type CollectJob } from "@amazon-monitor/shared";
import { confirmAction } from "../utils/confirm-action";

const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_TIMEOUT_MS = 20 * 60 * 1_000;

/** Live Amazon pages cannot prove what the SERP/BSR looked like on a past date. */
export function collectionDateError(date: string, today = isoDate()): string | null {
  if (!date) return "请先选择数据日期。";
  if (date > today) return `未来日期 ${date} 不能执行实时采集，请选择今天或历史日期。`;
  return null;
}

export function isHistoricalCollectionDate(date: string, today = isoDate()): boolean {
  return Boolean(date) && date < today;
}

export async function confirmHistoricalCollection(
  date: string,
  today = isoDate(),
  confirm: typeof confirmAction = confirmAction
): Promise<boolean> {
  if (!isHistoricalCollectionDate(date, today)) return true;
  return confirm(
    `所选业务日期为 ${date}。本次会重新访问 Amazon 当前实时页面，并将结果保存为该日期的业务快照；这不会还原当天真实的历史榜单。确认继续吗？`,
    { title: "确认历史日期重采", confirmLabel: "确认重采", cancelLabel: "取消" }
  );
}

/** Waiting stopped; the queued jobs themselves have not failed. */
export class CollectJobsWaitTimeoutError extends Error {
  readonly pendingJobs: readonly CollectJob[];

  constructor(pendingJobs: readonly CollectJob[]) {
    super("等待采集结果超时，任务仍在后台执行。请前往采集中心查看进度。");
    this.name = "CollectJobsWaitTimeoutError";
    this.pendingJobs = pendingJobs;
  }
}

export function isCollectJobsWaitTimeoutError(error: unknown): error is CollectJobsWaitTimeoutError {
  return error instanceof CollectJobsWaitTimeoutError;
}

export interface WaitForCollectJobsOptions {
  getJobStatus(id: number): Promise<CollectJob | null>;
  onPoll?(jobs: readonly CollectJob[]): Promise<void> | void;
  pollIntervalMs?: number;
  timeoutMs?: number;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

export async function waitForCollectJobs(
  jobs: readonly CollectJob[],
  options: WaitForCollectJobsOptions
): Promise<CollectJob[]> {
  const pendingJobs = new Map(jobs.map((job) => [job.id, job]));
  const completedJobs = new Map<number, CollectJob>();
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const startedAt = now();

  while (pendingJobs.size > 0) {
    const jobStatuses = await Promise.all(
      Array.from(pendingJobs.keys(), (jobId) => options.getJobStatus(jobId))
    );

    for (const jobStatus of jobStatuses) {
      if (!jobStatus) {
        throw new Error("Collect job no longer exists.");
      }

      if (jobStatus.status === "failed") {
        throw new Error(jobStatus.errorMessage || `Collect job ${jobStatus.id} failed.`);
      }

      if (jobStatus.status === "completed") {
        pendingJobs.delete(jobStatus.id);
        completedJobs.set(jobStatus.id, jobStatus);
        continue;
      }

      pendingJobs.set(jobStatus.id, jobStatus);
    }

    await options.onPoll?.(Array.from(pendingJobs.values()));

    if (pendingJobs.size === 0) {
      break;
    }

    if (now() - startedAt >= (options.timeoutMs ?? DEFAULT_TIMEOUT_MS)) {
      throw new CollectJobsWaitTimeoutError(Array.from(pendingJobs.values()));
    }

    await sleep(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  }

  return jobs.map((job) => completedJobs.get(job.id) ?? job);
}
