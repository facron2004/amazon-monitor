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
  /** Maximum acquisitions served by one warm browser before rotating (0 = unlimited). */
  maxUses?: () => number;
  /** Maximum lifetime in ms for one warm browser before rotating (0 = unlimited). */
  maxAgeMs?: () => number;
  now?: () => number;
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
  /** Close the warm browser, active unpooled browsers, and any pending startup. */
  closeShared(): Promise<void>;
  /** Forget a browser that was closed elsewhere so the pool cannot close it twice. */
  forget(browser: Browser): void;
  /** Reuse counters for the collectors UI (process-lifetime, monotonic). */
  stats(): BrowserPoolStats;
}

type DisconnectableBrowser = Browser & {
  on?: (event: "disconnected", listener: () => void) => void;
  off?: (event: "disconnected", listener: () => void) => void;
  removeListener?: (event: "disconnected", listener: () => void) => void;
};

/**
 * Keeps one browser process warm between collection jobs.
 *
 * Launching Chromium costs about a second per job and every keyword job used to
 * pay it; the warm browser keeps that cost out of the job path while the idle
 * timer guarantees the process does not outlive the work by more than `idleMs`.
 * Concurrency is safe: the idle timer only starts once every lease is released.
 */
export function createBrowserPool(options: BrowserPoolOptions): BrowserPool {
  const now = options.now ?? Date.now;
  let shared: Browser | null = null;
  let sharedUses = 0;
  let sharedCreatedAt = 0;
  let pendingLaunch: Promise<Browser> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let activeLeases = 0;
  let launches = 0;
  let reuses = 0;
  let concurrentPeak = 0;
  let idleCloses = 0;

  const activeBrowsers = new Set<Browser>();
  const leaseCounts = new Map<Browser, number>();
  const disconnectHandlers = new Map<Browser, () => void>();

  const clearIdle = () => {
    if (idleTimer === undefined) return;
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  const detachDisconnect = (browser: Browser) => {
    const handler = disconnectHandlers.get(browser);
    if (!handler) return;
    disconnectHandlers.delete(browser);
    const target = browser as DisconnectableBrowser;
    target.off?.("disconnected", handler);
    if (!target.off) target.removeListener?.("disconnected", handler);
  };

  const closeManagedBrowser = (browser: Browser): void | Promise<void> => {
    activeBrowsers.delete(browser);
    detachDisconnect(browser);
    return options.close(browser);
  };

  const attachDisconnect = (browser: Browser) => {
    if (disconnectHandlers.has(browser)) return;
    const handler = () => {
      activeBrowsers.delete(browser);
      disconnectHandlers.delete(browser);
      if (shared === browser) {
        shared = null;
        sharedUses = 0;
        sharedCreatedAt = 0;
        clearIdle();
      }
    };
    disconnectHandlers.set(browser, handler);
    (browser as DisconnectableBrowser).on?.("disconnected", handler);
  };

  const isSharedExpired = (browser: Browser): boolean => {
    if (!browser.isConnected()) return true;
    const maxUses = options.maxUses?.() ?? 0;
    if (maxUses > 0 && sharedUses >= maxUses) return true;
    const maxAgeMs = options.maxAgeMs?.() ?? 0;
    if (maxAgeMs > 0 && now() - sharedCreatedAt >= maxAgeMs) return true;
    return false;
  };

  const scheduleIdleClose = () => {
    clearIdle();
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if ((shared && (leaseCounts.get(shared) ?? 0) > 0) || activeLeases > 0) return;
      const browser = shared;
      shared = null;
      sharedUses = 0;
      sharedCreatedAt = 0;
      if (browser && browser.isConnected()) {
        idleCloses += 1;
        void closeManagedBrowser(browser);
      } else if (browser) {
        activeBrowsers.delete(browser);
        detachDisconnect(browser);
      }
    }, options.idleMs());
    const timer = idleTimer as { unref?: () => void };
    timer.unref?.();
  };

  const leaseFor = (browser: Browser): BrowserLease => {
    activeLeases += 1;
    concurrentPeak = Math.max(concurrentPeak, activeLeases);
    leaseCounts.set(browser, (leaseCounts.get(browser) ?? 0) + 1);
    let released = false;
    return {
      browser,
      release: () => {
        if (released) return;
        released = true;
        activeLeases = Math.max(0, activeLeases - 1);
        const remaining = Math.max(0, (leaseCounts.get(browser) ?? 1) - 1);
        if (remaining === 0) {
          leaseCounts.delete(browser);
        } else {
          leaseCounts.set(browser, remaining);
        }

        if (options.reuseEnabled() && shared === browser && !isSharedExpired(browser)) {
          if (remaining === 0 && activeLeases === 0) scheduleIdleClose();
          return;
        }
        if (shared === browser) {
          shared = null;
          sharedUses = 0;
          sharedCreatedAt = 0;
          clearIdle();
        }
        if (remaining === 0) {
          void closeManagedBrowser(browser);
        }
      }
    };
  };

  const launchBrowser = async (): Promise<Browser> => {
    const browser = await options.launch();
    launches += 1;
    activeBrowsers.add(browser);
    attachDisconnect(browser);
    return browser;
  };

  return {
    async acquire() {
      if (!options.reuseEnabled()) {
        return leaseFor(await launchBrowser());
      }
      if (shared && isSharedExpired(shared)) {
        const retired = shared;
        shared = null;
        sharedUses = 0;
        sharedCreatedAt = 0;
        clearIdle();
        if ((leaseCounts.get(retired) ?? 0) === 0) {
          void closeManagedBrowser(retired);
        }
      }
      if (shared) {
        clearIdle();
        sharedUses += 1;
        reuses += 1;
        return leaseFor(shared);
      }
      const reuseLaunch = pendingLaunch !== null;
      const launch = pendingLaunch ??= launchBrowser();
      try {
        const browser = await launch;
        if (pendingLaunch === launch) {
          shared = browser;
          sharedUses = 1;
          sharedCreatedAt = now();
        }
        // Shutdown can detach this launch while Chromium is booting.
        if (shared !== browser) throw new Error("Shared browser pool closed during startup");
        if (reuseLaunch) {
          sharedUses += 1;
          reuses += 1;
        }
        return leaseFor(browser);
      } finally {
        if (pendingLaunch === launch) pendingLaunch = null;
      }
    },

    async closeShared() {
      clearIdle();
      const launch = pendingLaunch;
      shared = null;
      sharedUses = 0;
      sharedCreatedAt = 0;
      pendingLaunch = null;
      const browsersToClose = [...activeBrowsers];
      activeBrowsers.clear();
      for (const browser of browsersToClose) {
        detachDisconnect(browser);
        await options.close(browser);
      }
      if (launch) {
        const startingBrowser = await launch.catch(() => null);
        if (startingBrowser) {
          activeBrowsers.delete(startingBrowser);
          detachDisconnect(startingBrowser);
          await options.close(startingBrowser);
        }
      }
    },

    stats() {
      return { launches, reuses, concurrentPeak, activeLeases, idleCloses };
    },

    forget(browser) {
      activeBrowsers.delete(browser);
      detachDisconnect(browser);
      if (shared !== browser) return;
      shared = null;
      sharedUses = 0;
      sharedCreatedAt = 0;
      clearIdle();
    }
  };
}
