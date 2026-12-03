import { describe, expect, it } from "vitest";
import { createAsyncViewRetryPolicy, createReloadGate } from "./asyncViewRetry";
import { planAsyncViewFailure } from "./asyncAppView";

const chunkError = new TypeError(
  "Failed to fetch dynamically imported module: http://127.0.0.1:5188/src/components/ActionCenterPanel.vue"
);

describe("planAsyncViewFailure", () => {
  it("retries in place and reloads the page on the first chunk failure", () => {
    const plan = planAsyncViewFailure({
      error: chunkError,
      retryPolicy: createAsyncViewRetryPolicy(),
      tryAutoReload: () => true,
      label: "运营行动中心",
    });

    expect(plan).toEqual({ retryable: true, reload: true });
  });

  it("only offers a reload once the module failed twice and the gate closed", () => {
    const retryPolicy = createAsyncViewRetryPolicy();
    const tryAutoReload = createReloadGate({ storage: null });
    const options = { error: chunkError, retryPolicy, tryAutoReload, label: "运营行动中心" };

    expect(planAsyncViewFailure(options)).toEqual({ retryable: true, reload: true });
    // The gate blocks a second automatic reload, and the policy has no retry left.
    expect(planAsyncViewFailure(options)).toEqual({ retryable: false, reload: false });
  });

  it("never reloads for errors that a reload cannot fix", () => {
    const plan = planAsyncViewFailure({
      error: new Error("Cannot read properties of undefined (reading 'kpis')"),
      retryPolicy: createAsyncViewRetryPolicy(),
      tryAutoReload: () => true,
      label: "运营行动中心",
    });

    expect(plan).toEqual({ retryable: true, reload: false });
  });

  it("restores the retry offer after a successful load", () => {
    const retryPolicy = createAsyncViewRetryPolicy();
    const options = {
      error: new Error("boom"),
      retryPolicy,
      tryAutoReload: () => true,
      label: "广告工作流",
    };

    expect(planAsyncViewFailure(options).retryable).toBe(true);
    expect(planAsyncViewFailure(options).retryable).toBe(false);
    retryPolicy.onSuccess();
    expect(planAsyncViewFailure(options).retryable).toBe(true);
  });
});
