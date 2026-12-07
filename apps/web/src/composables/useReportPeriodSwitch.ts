import { ref, type Ref } from "vue";
import type { InsightReportPeriod } from "../api-types";
import type { TabKey } from "../constants/tabs";
import { toErrorMessage } from "../utils/error-message";
import { createResponseSequence } from "../utils/latest-response";

export interface ReportPeriodSwitchOptions {
  date: Ref<string>;
  activeTab: Ref<TabKey>;
  /** Loading flag for the reports view (owned by the app controller). */
  loading: Ref<boolean>;
  /** Single error channel: writes both the inline banner and the toast. */
  setErrorMessage(message: string): void;
  /** Loads the period-scoped report workspace for `date` + `period`. */
  loadPeriodWorkspace(date: string, period: InsightReportPeriod): Promise<void>;
}

/**
 * Weekly/monthly switch for the reports view.
 *
 * Clicking "月" and then "周" again (or switching twice while the first request
 * is still in flight) left two loads racing. `loadPeriodWorkspace` writes four
 * fields at once, so the loser didn't produce a half-updated panel — it rolled
 * the *whole* panel one period back, and its `finally` cleared the loading flag
 * while the newer request was still running (skeleton gone, stale content).
 *
 * Only the newest switch may write state, report an error, or clear the loading
 * flag. The response token lives here rather than inside the store so the store
 * and the loading flag are guarded by the same generation.
 */
export function useReportPeriodSwitch(options: ReportPeriodSwitchOptions) {
  const reportPeriod = ref<InsightReportPeriod>("weekly");
  const sequence = createResponseSequence();

  async function setReportPeriod(period: InsightReportPeriod): Promise<void> {
    if (reportPeriod.value === period) return;
    // The selector is bound to `reportPeriod`, so it has to move immediately —
    // the guard below is about the *data* that arrives later, not the selection.
    reportPeriod.value = period;
    if (options.activeTab.value !== "reports") return;

    const token = sequence.begin();
    options.loading.value = true;
    options.setErrorMessage("");
    try {
      await options.loadPeriodWorkspace(options.date.value, period);
    } catch (error) {
      // A superseded request must not paint an error panel over the new period.
      if (!sequence.isCurrent(token)) return;
      options.setErrorMessage(toErrorMessage(error));
    } finally {
      // Only the newest switch owns the loading flag.
      if (sequence.isCurrent(token)) {
        options.loading.value = false;
      }
    }
  }

  return { reportPeriod, setReportPeriod };
}
