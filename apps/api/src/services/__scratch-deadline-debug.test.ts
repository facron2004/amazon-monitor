/**
 * SCRATCH — temporary instrumentation for the intermittent getTimerCount() flake.
 * Deleted after diagnosis; not part of the suite.
 *
 * Vitest 4 hides console output from passing tests ("silent: passed-only"
 * behaviour), so every diagnostic line is also appended to a log file.
 */
import { appendFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRuntimePersistence, AmazonAgentRunRequest } from "@amazon-monitor/agent";
import type { AgentRun, AgentRunOutput } from "@amazon-monitor/shared";
import { createStore, initSchema } from "../store.js";
import { AgentRuntimeService } from "./agent-runtime-service.js";

const LOG = "E:/Program/Amazon/apps/api/__scratch-timer-dump.log";
function log(line: string): void {
  appendFileSync(LOG, `${line}\n`);
  console.log(line);
}
log(`=== process ${String(process.pid)} loaded ===`);

const simulated = vi.hoisted(() => ({ execute: vi.fn(), desktop: vi.fn(), dispatch: vi.fn(), cancel: vi.fn() }));
vi.mock("@amazon-monitor/agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@amazon-monitor/agent")>()),
  executeAmazonAgentRun: simulated.execute
}));
vi.mock("./desktop-agent-transport.js", () => ({
  hasDesktopAgentTransport: simulated.desktop,
  getDesktopAgentConnection: () => null,
  startDesktopAgentRun: simulated.dispatch,
  cancelDesktopAgentRun: simulated.cancel
}));

type FakeTimerLike = {
  id?: number;
  type?: string;
  delay?: number;
  callAt?: number;
  createdAt?: number;
  func?: (...args: never[]) => unknown;
  args?: unknown[];
};
type ClockLike = { timers?: Record<string, FakeTimerLike>; jobs?: unknown[]; now?: number };

type Scheduled = { what: unknown; stack: string; timer: unknown; id: number | undefined };

const scheduled: Scheduled[] = [];
let currentClock: ClockLike | undefined;

function clockOf(): ClockLike | undefined {
  const direct = currentClock;
  const viaGlobal = (globalThis.setTimeout as unknown as { clock?: ClockLike }).clock;
  return direct ?? viaGlobal;
}

function timerIdOf(value: unknown): number | undefined {
  const id = (value as { id?: unknown } | undefined)?.id;
  return typeof id === "number" ? id : undefined;
}

function findScheduled(timer: FakeTimerLike, key: string): Scheduled | undefined {
  return (
    scheduled.find((entry) => entry.timer === timer) ??
    scheduled.find((entry) => entry.id !== undefined && String(entry.id) === key)
  );
}

function dumpLeftovers(label: string): void {
  const clock = clockOf();
  if (clock?.timers) {
    const ids = Object.keys(clock.timers);
    const jobs = clock.jobs ?? [];
    log(`[dump ${label}] count=${vi.getTimerCount()} timers=${ids.length} jobs=${jobs.length} now=${String(clock.now)} pid=${String(process.pid)}`);
    for (const id of ids) {
      const timer = clock.timers[id];
      const source = typeof timer.func === "function" ? String(timer.func).replace(/\s+/g, " ").slice(0, 800) : String(timer.func);
      log(
        `[dump ${label}] id=${id} type=${String(timer.type)} delay=${String(timer.delay)} callAt=${String(timer.callAt)} createdAt=${String(timer.createdAt)} func=${source}`
      );
      const match = findScheduled(timer, id);
      const where = match ? match.stack.replace(/\s+/g, " ").slice(0, 900) : "<not created through instrumented globals>";
      log(`[dump ${label}] id=${id} scheduledAt=${where}`);
    }
    return;
  }
  // No clock introspection: identify leftovers by clearing candidates and watching the count.
  const start = vi.getTimerCount();
  log(`[dump ${label}] count=${start} (probe mode) pid=${String(process.pid)}`);
  if (start === 0) return;
  for (let i = scheduled.length - 1; i >= 0 && vi.getTimerCount() > 0; i--) {
    const entry = scheduled[i]!;
    const before = vi.getTimerCount();
    clearTimeout(entry.timer as Parameters<typeof clearTimeout>[0]);
    if (vi.getTimerCount() < before) {
      log(`[dump ${label}] LIVE what=${String(entry.what)} createdAt=${entry.stack.replace(/\s+/g, " ").slice(0, 900)}`);
    }
  }
  const remaining = vi.getTimerCount();
  if (remaining > 0) log(`[dump ${label}] ${remaining} leftover(s) not attributable to instrumented timers`);
}

function check(label: string): void {
  log(`[ck ${label}] count=${vi.getTimerCount()} pid=${String(process.pid)}`);
  for (const entry of scheduled.slice(-6)) {
    log(`[ck ${label}] created what=${String(entry.what)} id=${String(entry.id)} at=${entry.stack.replace(/\s+/g, " ").slice(0, 500)}`);
  }
}

let cleanup: (() => void) | undefined;
afterEach(() => {
  dumpLeftovers("afterEach-before-cleanup");
  cleanup?.();
  cleanup = undefined;
  dumpLeftovers("afterEach-after-cleanup");
  vi.useRealTimers();
  currentClock = undefined;
  Object.values(simulated).forEach((mock) => mock.mockReset());
  scheduled.length = 0;
});

function instrumentTimer(name: string): void {
  const record = globalThis as unknown as Record<string, (...args: never[]) => unknown>;
  const original = record[name];
  if (typeof original !== "function") return;
  record[name] = ((...args: never[]) => {
    const stack = new Error(`${name}-created`).stack ?? "";
    const timer = original(...args);
    scheduled.push({ what: name, stack, timer, id: timerIdOf(timer) });
    return timer;
  }) as never;
}

function fixture(desktop: boolean) {
  const db = new DatabaseSync(":memory:");
  initSchema(db);
  const store = createStore(db);
  const user = store.listUsers()[0]!;
  const session = store.createAgentSession({ orgId: user.orgId, userId: user.id, title: "Deadline" });
  const run = store.createAgentRun({
    sessionId: session.id,
    orgId: user.orgId,
    userId: user.id,
    taskType: "query",
    input: "Check category",
    model: "test-model",
    fallbackModel: "test-fallback"
  });
  let persistence!: AgentRuntimePersistence;
  let signal: AbortSignal | undefined;
  simulated.desktop.mockReturnValue(desktop);
  simulated.dispatch.mockImplementation((_run: AgentRun, _scope: unknown, _config: unknown, value: AgentRuntimePersistence) => {
    persistence = value;
  });
  simulated.execute.mockImplementation(
    (_config: unknown, _backend: unknown, value: AgentRuntimePersistence, request: AmazonAgentRunRequest) => {
      persistence = value;
      signal = request.context.signal;
      return new Promise<AgentRunOutput>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("Aborted")), { once: true });
      });
    }
  );
  const runtime = new AgentRuntimeService(store, {
    enabled: true,
    primaryModel: "test-model",
    fallbackModel: "test-fallback",
    reasoningEffort: "medium",
    maxTurns: 10,
    maxRunDurationMs: 1_000,
    tracingDisabled: true
  });
  cleanup = () => {
    runtime.cancel(run.id, user.orgId);
    db.close();
  };
  vi.useFakeTimers();
  currentClock = (globalThis.setTimeout as unknown as { clock?: ClockLike }).clock;
  scheduled.length = 0;
  check("after-fake-timers");
  instrumentTimer("setTimeout");
  instrumentTimer("setInterval");
  instrumentTimer("setImmediate");
  runtime.start(run, { datasets: ["category"], categoryId: 1 });
  check("after-start");
  return { store, run, user, runtime, persistence, signal };
}

function emptyReport(): AgentRunOutput {
  return {
    schemaVersion: 2,
    reportStatus: "insufficient_evidence",
    summary: "No evidence",
    conclusions: [],
    freshness: {
      status: "fresh",
      checkedAt: new Date().toISOString(),
      maxAgeHours: 24,
      oldestEvidenceAt: null,
      staleSources: [],
      dataGaps: [],
      warnings: []
    },
    riskNotes: [],
    recommendedActions: []
  };
}

describe.each([false, true])("scratch deadline debug, desktop=%s", (desktop) => {
  it("timeout path", async () => {
    const { store, run, user, persistence } = fixture(desktop);
    log(`[test] timeout path begin desktop=${String(desktop)} pid=${String(process.pid)}`);
    persistence.appendEvent(run.id, "tool.started", {
      callKey: "pending",
      toolName: "get_category_snapshot",
      arguments: { categoryId: 1 }
    });
    check("after-tool-started");
    await vi.advanceTimersByTimeAsync(1_001);
    check("after-advance");
    log(`[test] timeout path count-at-old-assertion-88=${vi.getTimerCount()}`);
    expect(store.getAgentRun(run.id, user.orgId)).toMatchObject({
      status: "failed",
      output: null,
      errorMessage: "Agent run exceeded 1000ms"
    });
    persistence.complete(run.id, {
      ...emptyReport(),
      recommendedActions: [
        {
          type: "recollect",
          title: "Recollect",
          rationale: "Missing evidence",
          evidenceRefs: [],
          riskLevel: "L2",
          requiresApproval: true,
          payload: { taskType: "category", targetId: 1, date: "2026-11-04" }
        }
      ]
    });
    check("after-late-complete");
    persistence.fail(run.id, "Late failure");
    check("after-late-fail");
  });

  it("complete path", async () => {
    const { store, run, user, persistence } = fixture(desktop);
    log(`[test] complete path begin desktop=${String(desktop)} pid=${String(process.pid)}`);
    persistence.complete(run.id, emptyReport());
    check("after-complete");
    log(`[test] complete path count-at-old-assertion-98=${vi.getTimerCount()}`);
    await vi.advanceTimersByTimeAsync(60_000);
    check("after-advance");
    expect(store.getAgentRun(run.id, user.orgId)?.status).toBe("completed");
    expect(store.listAgentRunEvents(run.id).some((event) => event.type === "run.timed_out")).toBe(false);
  });
});
