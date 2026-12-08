import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Browser } from "playwright";
import { createBrowserPool } from "./browser-lease.js";

function fakeBrowser(connected = true) {
  let online = connected;
  const listeners = new Map<string, Set<() => void>>();
  return {
    isConnected: () => online,
    setConnected: (value: boolean) => {
      online = value;
    },
    on: (event: string, listener: () => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
    },
    off: (event: string, listener: () => void) => {
      listeners.get(event)?.delete(listener);
    },
    emitDisconnected: () => {
      online = false;
      for (const listener of listeners.get("disconnected") ?? []) listener();
    },
    close: vi.fn(async () => undefined)
  } as unknown as Browser & { setConnected(value: boolean): void; emitDisconnected(): void };
}

function createPool(overrides: Partial<Parameters<typeof createBrowserPool>[0]> = {}) {
  const launched: Browser[] = [];
  const closed: Browser[] = [];
  let reuse = true;
  const pool = createBrowserPool({
    launch: async () => {
      const browser = fakeBrowser();
      launched.push(browser);
      return browser;
    },
    close: (browser) => {
      closed.push(browser);
    },
    reuseEnabled: () => reuse,
    idleMs: () => 60_000,
    ...overrides
  });
  return {
    pool,
    launched,
    closed,
    setReuse: (value: boolean) => {
      reuse = value;
    }
  };
}

describe("browser pool", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps one browser warm across sequential jobs", async () => {
    const { pool, launched, closed } = createPool();

    const first = await pool.acquire();
    first.release();
    const second = await pool.acquire();
    second.release();

    expect(launched).toHaveLength(1);
    expect(second.browser).toBe(first.browser);
    expect(closed).toHaveLength(0);
  });

  it("closes the warm browser after the idle window", async () => {
    const { pool, launched, closed } = createPool();

    const lease = await pool.acquire();
    lease.release();
    expect(closed).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(60_001);

    expect(closed).toEqual([launched[0]]);
    // The next job launches a fresh browser.
    const next = await pool.acquire();
    expect(launched).toHaveLength(2);
    next.release();
  });

  it("does not close a browser that another job still holds", async () => {
    const { pool, closed } = createPool();

    const first = await pool.acquire();
    const second = await pool.acquire();
    first.release();
    await vi.advanceTimersByTimeAsync(60_001);
    expect(closed).toHaveLength(0);

    second.release();
    await vi.advanceTimersByTimeAsync(60_001);
    expect(closed).toHaveLength(1);
  });

  it("shares one cold launch across concurrent jobs", async () => {
    const { pool, launched, closed } = createPool();
    const leases = await Promise.all(Array.from({ length: 4 }, () => pool.acquire()));

    expect(launched).toHaveLength(1);
    expect(leases.every((lease) => lease.browser === launched[0])).toBe(true);
    expect(pool.stats()).toMatchObject({ launches: 1, reuses: 3, concurrentPeak: 4, activeLeases: 4 });
    for (const lease of leases) lease.release();
    await vi.advanceTimersByTimeAsync(60_001);
    expect(closed).toEqual([launched[0]]);
  });

  it("retries after a shared cold launch fails", async () => {
    const failure = new Error("Chromium failed to launch");
    const launch = vi.fn<() => Promise<Browser>>().mockRejectedValueOnce(failure).mockResolvedValue(fakeBrowser());
    const { pool } = createPool({ launch });

    expect(await Promise.allSettled([pool.acquire(), pool.acquire()])).toEqual([
      { status: "rejected", reason: failure },
      { status: "rejected", reason: failure }
    ]);
    expect(launch).toHaveBeenCalledOnce();
    expect(pool.stats()).toMatchObject({ launches: 0, reuses: 0, activeLeases: 0 });
    (await pool.acquire()).release();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("closes an in-flight launch without disturbing a later acquisition", async () => {
    const startup = Promise.withResolvers<Browser>();
    const startingBrowser = fakeBrowser();
    const nextBrowser = fakeBrowser();
    const launch = vi.fn<() => Promise<Browser>>().mockReturnValueOnce(startup.promise).mockResolvedValue(nextBrowser);
    const { pool, closed } = createPool({ launch });
    const waiting = Promise.allSettled([pool.acquire(), pool.acquire()]);

    const closing = pool.closeShared();
    const next = await pool.acquire();
    startup.resolve(startingBrowser);
    await closing;

    expect((await waiting).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(closed).toEqual([startingBrowser]);
    expect(next.browser).toBe(nextBrowser);
    next.release();
    (await pool.acquire()).release();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("launches per job when reuse is disabled", async () => {
    const { pool, launched, closed, setReuse } = createPool();
    setReuse(false);

    const [first, second] = await Promise.all([pool.acquire(), pool.acquire()]);
    expect(second.browser).not.toBe(first.browser);
    first.release();
    second.release();

    expect(launched).toHaveLength(2);
    expect(closed).toHaveLength(2);
  });

  it("replaces a warm browser that crashed", async () => {
    const { pool, launched } = createPool();

    const first = await pool.acquire();
    (first.browser as unknown as { setConnected(value: boolean): void }).setConnected(false);
    first.release();

    const second = await pool.acquire();
    expect(launched).toHaveLength(2);
    expect(second.browser).not.toBe(first.browser);
    second.release();
  });

  it("forgets a browser closed elsewhere", async () => {
    const { pool, launched, closed } = createPool();

    const lease = await pool.acquire();
    pool.forget(lease.browser);
    lease.release();
    await vi.advanceTimersByTimeAsync(60_001);

    // The pool no longer owns it, so releasing does not schedule another close.
    expect(closed).toEqual([launched[0]]);
  });

  it("tracks launches, reuses, peak concurrency and idle closes", async () => {
    const { pool } = createPool();

    const first = await pool.acquire();
    const second = await pool.acquire();
    expect(pool.stats()).toMatchObject({
      launches: 1,
      reuses: 1,
      concurrentPeak: 2,
      activeLeases: 2,
      idleCloses: 0
    });

    first.release();
    second.release();
    expect(pool.stats().activeLeases).toBe(0);

    vi.advanceTimersByTime(60_000);
    expect(pool.stats().idleCloses).toBe(1);
  });

  it("evicts a crashed warm browser on disconnected without incrementing idleCloses", async () => {
    const { pool, launched } = createPool();

    const first = await pool.acquire();
    first.release();

    (first.browser as unknown as { emitDisconnected(): void }).emitDisconnected();
    await vi.advanceTimersByTimeAsync(60_001);

    expect(pool.stats().idleCloses).toBe(0);
    const second = await pool.acquire();
    expect(launched).toHaveLength(2);
    expect(second.browser).not.toBe(first.browser);
    second.release();
  });

  it("rotates warm browsers when maxUses or maxAgeMs is reached", async () => {
    let now = 1_000_000;
    const { pool, launched, closed } = createPool({
      maxUses: () => 2,
      maxAgeMs: () => 30_000,
      now: () => now
    });

    const use1 = await pool.acquire();
    use1.release();
    const use2 = await pool.acquire();
    expect(use2.browser).toBe(launched[0]);
    use2.release();
    // Over maxUses (2) -> retired cleanly on release.
    expect(closed).toEqual([launched[0]]);

    const use3 = await pool.acquire();
    expect(use3.browser).toBe(launched[1]);
    use3.release();
    now += 30_000;
    const use4 = await pool.acquire();
    expect(use4.browser).toBe(launched[2]);
    expect(closed).toEqual([launched[0], launched[1]]);
    use4.release();
  });

  it("closes active unpooled browsers on closeShared", async () => {
    const { pool, launched, closed, setReuse } = createPool();
    setReuse(false);

    const first = await pool.acquire();
    const second = await pool.acquire();
    await pool.closeShared();

    expect(closed).toEqual([launched[0], launched[1]]);
    first.release();
    second.release();
  });
});
