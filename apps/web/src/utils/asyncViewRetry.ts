/**
 * Retry policy for asynchronously loaded views.
 *
 * A dynamic import can fail because the module URL itself went stale (dev
 * server HMR invalidation, dependency re-optimisation). Retrying that exact
 * URL cannot recover, so the policy hands out the retry handler only for the
 * first failure; every later failure returns null, which lets the UI fall
 * back to a full page reload that rebuilds the module graph from the current
 * URLs.
 */
export interface AsyncViewRetryPolicy {
  /**
   * Register a loader failure.
   * Returns the handler the UI should offer, or null when the UI should
   * reload the page instead.
   */
  onFailure(retry: () => void): (() => void) | null;
  /** Reset the policy after the view loaded successfully. */
  onSuccess(): void;
  /** Number of failures seen since the last success. */
  readonly failures: number;
}

export function createAsyncViewRetryPolicy(maxRetries = 1): AsyncViewRetryPolicy {
  let failures = 0;
  return {
    onFailure(retry: () => void): (() => void) | null {
      failures += 1;
      if (failures > maxRetries) {
        return null;
      }
      return retry;
    },
    onSuccess(): void {
      failures = 0;
    },
    get failures(): number {
      return failures;
    }
  };
}

/**
 * Messages browsers produce when a `import()` — or a `<link rel=modulepreload>`
 * injected for one — cannot be resolved. Chrome: "Failed to fetch dynamically
 * imported module", Safari: "Importing a module script failed", Firefox:
 * "error loading dynamically imported module".
 */
const DYNAMIC_IMPORT_FAILURE =
  /dynamically imported module|importing a module script failed|error loading dynamically imported module|unable to preload css|failed to fetch/i;

/** True when `error` looks like a module/chunk fetch failure rather than a
 * component-level error. Only that class is worth a page reload: the module
 * URL, not the component, is what went stale. */
export function isDynamicImportError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "ChunkLoadError") return true;
  return DYNAMIC_IMPORT_FAILURE.test(error.message);
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ReloadGateOptions {
  /** Minimum delay between two automatic reloads for the same key. */
  windowMs?: number;
  keyPrefix?: string;
  /** Injectable clock for tests. */
  now?: () => number;
  /** `undefined` auto-detects `sessionStorage`, `null` disables persistence. */
  storage?: StorageLike | null;
}

function detectSessionStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    // Storage can be blocked (privacy modes, sandboxed frames).
    return null;
  }
}

/**
 * Builds a gate that answers "may I reload the page for this key now?".
 *
 * The timestamp is kept in `sessionStorage` so the limit survives the reload
 * itself — otherwise a persistently broken chunk would reload forever. A
 * plain in-memory map backs it up for environments without storage, and the
 * whole thing degrades to "allow" when nothing can be persisted.
 */
export function createReloadGate(options: ReloadGateOptions = {}): (key: string) => boolean {
  const windowMs = options.windowMs ?? 60_000;
  const keyPrefix = options.keyPrefix ?? "amazon-monitor:view-reload:";
  const now = options.now ?? (() => Date.now());
  const storage = options.storage === undefined ? detectSessionStorage() : options.storage;
  const memory = new Map<string, number>();

  function read(storageKey: string): number | null {
    try {
      const raw = storage?.getItem(storageKey);
      if (raw !== null && raw !== undefined) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return parsed;
      }
    } catch {
      // Fall through to the in-memory record.
    }
    return memory.get(storageKey) ?? null;
  }

  function write(storageKey: string, at: number): void {
    memory.set(storageKey, at);
    try {
      storage?.setItem(storageKey, String(at));
    } catch {
      // Persisting is best effort; the in-memory record still guards this page.
    }
  }

  return function tryAcquire(key: string): boolean {
    const storageKey = `${keyPrefix}${key}`;
    const last = read(storageKey);
    const at = now();
    if (last !== null && at - last < windowMs) return false;
    write(storageKey, at);
    return true;
  };
}
