import type { Browser } from "playwright";

/** Handle for one unit of work using a (possibly shared) browser. */
export interface BrowserLease {
  browser: Browser;
  /** Hand the browser back: reused when the pool is warm, closed otherwise. */
  release(): void;
}

export interface BrowserPoolOptions {
  launch(): Promise<Browser>;
  close(browser: Browser): void | Promise<void>;
  /** Reuse is unsafe when each launch picks a different proxy (egress changes). */
  reuseEnabled(): boolean;
  /** How long a released browser stays warm before it is closed. */
  idleMs(): number;
}

export interface BrowserPoolStats {
  /** Chromium processes launched by the pool. */
  launches: number;
  /** Acquisitions served by an existing browser or its in-flight launch. */
  reuses: number;
  /** Highest number of simultaneous leases seen. */
  concurrentPeak: number;
  /** Leases currently held. */
  activeLeases: number;
  /** Warm browsers closed by the idle timer. */
  idleCloses: number;
}

export interface BrowserPool {
  acquire(): Promise<BrowserLease>;
  /** Close the warm browser or drain and close a pending startup. */
  closeShared(): Promise<void>;
  /** Forget a browser that was closed elsewhere so the pool cannot close it twice. */
  forget(browser: Browser): void;
  /** Reuse counters for the collectors UI (process-lifetime, monotonic). */
  stats(): BrowserPoolStats;
}

/**
 * Keeps one browser process warm between collection jobs.
 *
 * Launching Chromium costs about a second per job and every keyword job used to
 * pay it; the warm browser keeps that cost out of the job path while the idle
 * timer guarantees the process does not outlive the work by more than `idleMs`.
 * Concurrency is safe: the idle timer only starts once every lease is released.
 */
export function createBrowserPool(options: BrowserPoolOptions): BrowserPool {
  let shared: Browser | null = null;
  let pendingLaunch: Promise<Browser> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let activeLeases = 0;
  let launches = 0;
  let reuses = 0;
  let concurrentPeak = 0;
  let idleCloses = 0;

  const clearIdle = () => {
    if (idleTimer === undefined) return;
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  const scheduleIdleClose = () => {
    clearIdle();
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (activeLeases > 0) return;
      const browser = shared;
      shared = null;
      if (browser) {
        idleCloses += 1;
        void options.close(browser);
      }
    }, options.idleMs());
    const timer = idleTimer as { unref?: () => void };
    timer.unref?.();
  };

  const leaseFor = (browser: Browser): BrowserLease => {
    activeLeases += 1;
    concurrentPeak = Math.max(concurrentPeak, activeLeases);
    let released = false;
    return {
      browser,
      release: () => {
        if (released) return;
        released = true;
        activeLeases = Math.max(0, activeLeases - 1);
        if (options.reuseEnabled() && shared === browser && browser.isConnected()) {
          if (activeLeases === 0) scheduleIdleClose();
          return;
        }
        if (shared === browser) {
          shared = null;
          clearIdle();
        }
        void options.close(browser);
      }
    };
  };

  const launchBrowser = async (): Promise<Browser> => {
    const browser = await options.launch();
    launches += 1;
    return browser;
  };

  return {
    async acquire() {
      if (!options.reuseEnabled()) {
        return leaseFor(await launchBrowser());
      }
      if (shared && !shared.isConnected()) {
        shared = null;
        clearIdle();
      }
      if (shared) {
        clearIdle();
        reuses += 1;
        return leaseFor(shared);
      }
      const reuseLaunch = pendingLaunch !== null;
      const launch = pendingLaunch ??= launchBrowser();
      try {
        const browser = await launch;
        if (pendingLaunch === launch) shared = browser;
        // Shutdown can detach this launch while Chromium is booting.
        if (shared !== browser) throw new Error("Shared browser pool closed during startup");
        if (reuseLaunch) reuses += 1;
        return leaseFor(browser);
      } finally {
        if (pendingLaunch === launch) pendingLaunch = null;
      }
    },

    async closeShared() {
      clearIdle();
      const browser = shared;
      const launch = pendingLaunch;
      shared = null;
      pendingLaunch = null;
      if (browser) await options.close(browser);
      if (launch) {
        const startingBrowser = await launch.catch(() => null);
        if (startingBrowser) await options.close(startingBrowser);
      }
    },

    stats() {
      return { launches, reuses, concurrentPeak, activeLeases, idleCloses };
    },

    forget(browser) {
      if (shared !== browser) return;
      shared = null;
      clearIdle();
    }
  };
}
