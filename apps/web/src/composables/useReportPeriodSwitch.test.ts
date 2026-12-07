import { describe, expect, it } from "vitest";
import { ref } from "vue";
import type { InsightReportPeriod } from "../api-types";
import type { TabKey } from "../constants/tabs";
import { useReportPeriodSwitch } from "./useReportPeriodSwitch";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Switching 周 → 月 → 周 while requests are in flight used to let the loser of
 * the race win: `loadPeriodWorkspace` writes four fields atomically, so a stale
 * response rolled the whole panel one period back and its `finally` cleared the
 * loading flag while the newest request was still running.
 */
describe("report period switch race", () => {
  function setup(activeTabKey: TabKey = "reports") {
    const date = ref("2026-12-05");
    const activeTab = ref<TabKey>(activeTabKey);
    const loading = ref(false);
    const messages: string[] = [];
    const requests: Array<{ period: InsightReportPeriod; request: Deferred<void> }> = [];
    const { reportPeriod, setReportPeriod } = useReportPeriodSwitch({
      date,
      activeTab,
      loading,
      setErrorMessage: (message) => {
        messages.push(message);
      },
      loadPeriodWorkspace: (_date, period) => {
        const request = deferred<void>();
        requests.push({ period, request });
        return request.promise;
      }
    });
    return { reportPeriod, setReportPeriod, loading, messages, requests, activeTab };
  }

  it("keeps the loading flag on until the newest switch settles", async () => {
    const { setReportPeriod, loading, requests } = setup();

    const first = setReportPeriod("monthly");
    expect(loading.value).toBe(true);
    const second = setReportPeriod("weekly");
    expect(loading.value).toBe(true);

    // The stale (monthly) request resolves first — it must not clear loading.
    requests[0]!.request.resolve();
    await first;
    expect(loading.value).toBe(true);

    requests[1]!.request.resolve();
    await second;
    expect(loading.value).toBe(false);
  });

  it("drops the error of a superseded switch", async () => {
    const { setReportPeriod, loading, messages, requests } = setup();

    const stale = setReportPeriod("monthly");
    void setReportPeriod("weekly");

    requests[0]!.request.reject(new Error("monthly report failed"));
    await stale;

    // Only the "clear messages" entries — no error banner for the stale period.
    expect(messages.filter(Boolean)).toEqual([]);
    expect(loading.value).toBe(true);
  });

  it("reports an error from the current switch", async () => {
    const { setReportPeriod, messages, requests } = setup();

    const current = setReportPeriod("monthly");
    requests[0]!.request.reject(new Error("monthly report failed"));
    await current;

    expect(messages.filter(Boolean)).toEqual(["monthly report failed"]);
  });

  it("moves the selector without loading when the reports tab is not open", async () => {
    const { setReportPeriod, reportPeriod, loading, requests } = setup("overview");

    await setReportPeriod("monthly");

    expect(reportPeriod.value).toBe("monthly");
    expect(requests).toHaveLength(0);
    expect(loading.value).toBe(false);
  });

  it("ignores a switch to the period that is already selected", async () => {
    const { setReportPeriod, requests } = setup();

    await setReportPeriod("weekly");
    expect(requests).toHaveLength(0);
  });
});
