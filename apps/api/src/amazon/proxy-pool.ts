import { URL } from "node:url";
import { intEnv, proxyCooldownMs, proxyDynamicTtlMs, proxyFailClosed } from "./config.js";

export interface ParsedProxy {
  server: string;
  username?: string;
  password?: string;
}

export interface ProxyItem {
  url: string;
  failures: number;
  cooldownUntil: number;
  cooldownStrikes: number;
  lastUsed: number;
  lastUsedSeq: number;
}

export class ProxyPoolExhaustedError extends Error {
  constructor(
    message = "Proxy pool exhausted and fail-closed mode is enabled (AMAZON_COLLECT_PROXY_FAIL_CLOSED=true)."
  ) {
    super(message);
    this.name = "ProxyPoolExhaustedError";
  }
}

/**
 * Process-lifetime counters of the "no proxy available" path.
 *
 * `getProxy()` returning `null` means the caller launches Chromium **without** a proxy, so
 * the server's real egress IP is what Amazon sees. When that happens because every
 * configured proxy is dead (rather than because no proxy was configured at all) it is an
 * operational problem worth a warning and a counter — silence was the bug.
 */
export interface ProxyPoolDiagnostics {
  /** Proxies from `AMAZON_COLLECT_PROXIES`. */
  configuredStaticProxies: number;
  /** Static proxies currently available (healthy or past half-open cooldown). */
  activeStaticProxies: number;
  /** Static proxies currently cooling down before half-open recovery. */
  coolingDownStaticProxies: number;
  /** `AMAZON_COLLECT_PROXY_MAX_FAILURES`. */
  maxFailures: number;
  /** Whether `AMAZON_COLLECT_PROXY_API` is configured. */
  dynamicApiConfigured: boolean;
  /** Dynamic-proxy fetches that threw (network / non-OK / empty / invalid body). */
  dynamicApiFailureCount: number;
  /** `getProxy()` calls that answered "direct connection" in a proxy-free setup. */
  directConnectionRequests: number;
  /** `getProxy()` calls that hit exhaustion when proxies were configured. */
  exhaustedEvents: number;
  /** ISO timestamp of the last exhaustion, `null` until it happens once. */
  lastExhaustedAt: string | null;
  /** Whether exhaustion throws `ProxyPoolExhaustedError` instead of falling back to direct egress. */
  failClosed: boolean;
}

/** How often the exhaustion warning is allowed to repeat (first occurrence always logs). */
const EXHAUSTION_WARN_INTERVAL_MS = 5 * 60_000;
const DYNAMIC_PROXY_FETCH_TIMEOUT_MS = 5_000;
const ALLOWED_PROXY_PROTOCOLS = new Set(["http:", "https:", "socks4:", "socks5:", "socks5h:"]);

const parsedProxyRawUrls = new WeakMap<ParsedProxy, string>();

/** Remove embedded credentials/query/path from a proxy URL for safe logging and diagnostics. */
export function redactProxyUrl(proxyUrl: string): string {
  const trimmed = proxyUrl.trim();
  if (!trimmed) return "";
  try {
    const withScheme = trimmed.includes("://") ? trimmed : `http://${trimmed}`;
    const url = new URL(withScheme);
    if (url.host) {
      return `${url.protocol}//${url.host}`;
    }
  } catch {
    // Fall through to regex redaction below.
  }
  return trimmed
    .replace(/:\/\/[^/@\s]+@/g, "://")
    .replace(/^[^/@\s]+@/, "")
    .replace(/[?#].*$/, "");
}

/** Raw proxy string associated with a `ParsedProxy` returned by `ProxyPool.getProxy()`. */
export function getProxyRawUrl(proxy: ParsedProxy): string | undefined {
  return parsedProxyRawUrls.get(proxy);
}

function extractProxyFromJson(payload: unknown): string | null {
  if (typeof payload === "string") {
    const trimmed = payload.trim();
    return trimmed || null;
  }
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const found = extractProxyFromJson(item);
      if (found) return found;
    }
    return null;
  }
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const record = payload as Record<string, unknown>;
  for (const key of ["proxy", "url", "server", "ip", "host"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  if ("data" in record) {
    return extractProxyFromJson(record.data);
  }
  return null;
}

export class ProxyPool {
  private static instance: ProxyPool | null = null;

  private staticProxies: ProxyItem[] = [];
  private maxFailures = 3;
  private proxyApiUrl: string | null = null;
  private currentApiProxy: string | null = null;
  private currentApiProxyFetchedAt = 0;
  private pendingApiFetch: Promise<string | null> | null = null;
  private usageSeq = 0;

  private dynamicApiFailureCount = 0;
  private directConnectionRequests = 0;
  private exhaustedEvents = 0;
  private lastExhaustedAt: string | null = null;
  private lastExhaustionWarnAt = 0;

  private constructor() {
    this.maxFailures = intEnv("AMAZON_COLLECT_PROXY_MAX_FAILURES", 3, 1, 20);
    this.proxyApiUrl = process.env.AMAZON_COLLECT_PROXY_API?.trim() || null;
    const staticProxiesStr = process.env.AMAZON_COLLECT_PROXIES;
    if (staticProxiesStr) {
      this.staticProxies = staticProxiesStr
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean)
        .filter((url) => {
          if (this.parseProxyUrl(url)) return true;
          console.warn(`[ProxyPool] Ignoring invalid static proxy entry: ${redactProxyUrl(url)}`);
          return false;
        })
        .map((url) => ({
          url,
          failures: 0,
          cooldownUntil: 0,
          cooldownStrikes: 0,
          lastUsed: 0,
          lastUsedSeq: 0
        }));
    }
  }

  public static getInstance(): ProxyPool {
    if (!this.instance) {
      this.instance = new ProxyPool();
    }
    return this.instance;
  }

  public static resetInstance(): void {
    this.instance = null;
  }

  /**
   * Get parsed proxy config for Playwright launch options.
   *
   * Returns `null` when no proxies are configured (direct egress is expected), or when
   * configured proxies are exhausted and `AMAZON_COLLECT_PROXY_FAIL_CLOSED` is not enabled.
   * When fail-closed is enabled and configured proxies are exhausted, throws
   * `ProxyPoolExhaustedError` instead of falling back to the server's real egress IP.
   */
  public async getProxy(): Promise<ParsedProxy | null> {
    const now = Date.now();
    const staticProxy = this.getNextStaticProxy(now);
    if (staticProxy) {
      staticProxy.lastUsed = now;
      staticProxy.lastUsedSeq = ++this.usageSeq;
      const parsed = this.parseProxyUrl(staticProxy.url);
      if (parsed) {
        parsedProxyRawUrls.set(parsed, staticProxy.url);
        return parsed;
      }
    }

    if (this.proxyApiUrl) {
      const ttl = proxyDynamicTtlMs();
      if (this.currentApiProxy && ttl > 0 && now - this.currentApiProxyFetchedAt >= ttl) {
        this.currentApiProxy = null;
        this.currentApiProxyFetchedAt = 0;
      }

      if (!this.currentApiProxy) {
        let initiatedFetch = false;
        if (!this.pendingApiFetch) {
          initiatedFetch = true;
          this.pendingApiFetch = this.fetchDynamicProxy();
        }
        const inFlight = this.pendingApiFetch;
        try {
          const fetched = await inFlight;
          if (fetched) {
            this.currentApiProxy = fetched;
            this.currentApiProxyFetchedAt = Date.now();
          }
        } catch (error) {
          if (initiatedFetch) {
            this.dynamicApiFailureCount += 1;
            console.error("[ProxyPool] Failed to fetch proxy from API:", error);
          }
          this.recordExhausted();
          if (proxyFailClosed()) {
            throw new ProxyPoolExhaustedError();
          }
          return null;
        } finally {
          if (this.pendingApiFetch === inFlight) {
            this.pendingApiFetch = null;
          }
        }
      }

      if (this.currentApiProxy) {
        const parsed = this.parseProxyUrl(this.currentApiProxy);
        if (parsed) {
          parsedProxyRawUrls.set(parsed, this.currentApiProxy);
          return parsed;
        }
        this.currentApiProxy = null;
        this.currentApiProxyFetchedAt = 0;
      }
    }

    if (this.staticProxies.length === 0 && !this.proxyApiUrl) {
      // No proxy configured at all: direct connection is the documented setup.
      this.directConnectionRequests += 1;
      return null;
    }

    this.recordExhausted();
    if (proxyFailClosed()) {
      throw new ProxyPoolExhaustedError();
    }
    return null;
  }

  /** Counters for `/api/collectors/browser-pool` and operational triage. */
  public getDiagnostics(): ProxyPoolDiagnostics {
    const now = Date.now();
    const activeStaticProxies = this.staticProxies.filter((proxy) => this.isStaticProxyAvailable(proxy, now)).length;
    const coolingDownStaticProxies = this.staticProxies.filter(
      (proxy) => proxy.failures >= this.maxFailures && proxy.cooldownUntil > now
    ).length;
    return {
      configuredStaticProxies: this.staticProxies.length,
      activeStaticProxies,
      coolingDownStaticProxies,
      maxFailures: this.maxFailures,
      dynamicApiConfigured: Boolean(this.proxyApiUrl),
      dynamicApiFailureCount: this.dynamicApiFailureCount,
      directConnectionRequests: this.directConnectionRequests,
      exhaustedEvents: this.exhaustedEvents,
      lastExhaustedAt: this.lastExhaustedAt,
      failClosed: proxyFailClosed()
    };
  }

  private recordExhausted(): void {
    this.exhaustedEvents += 1;
    this.lastExhaustedAt = new Date().toISOString();
    const now = Date.now();
    if (this.lastExhaustionWarnAt !== 0 && now - this.lastExhaustionWarnAt < EXHAUSTION_WARN_INTERVAL_MS) {
      return;
    }
    this.lastExhaustionWarnAt = now;
    const activeCount = this.staticProxies.filter((proxy) => this.isStaticProxyAvailable(proxy, now)).length;
    const failClosed = proxyFailClosed();
    console.warn(
      `[ProxyPool] Proxy pool exhausted — ${failClosed ? "failing closed (ProxyPoolExhaustedError)." : "launching WITHOUT a proxy."} `
      + `${failClosed ? "" : "The server's real egress IP will be visible to Amazon. "}`
      + `activeStatic=${activeCount}`
      + `/${this.staticProxies.length}, maxFailures=${this.maxFailures}, `
      + `dynamicApi=${this.proxyApiUrl ? "enabled" : "disabled"}, exhaustedEvents=${this.exhaustedEvents}. `
      + "Check the proxy provider / AMAZON_COLLECT_PROXIES and consider failing the job instead of collecting directly."
    );
  }

  /**
   * Mark a proxy URL (or exact raw URL) as failed so it rotates/cools down.
   */
  public reportFailure(proxyUrl: string): void {
    const staticProxy = this.findStaticProxy(proxyUrl);
    const redacted = redactProxyUrl(proxyUrl) || "<unknown>";
    if (staticProxy) {
      staticProxy.failures += 1;
      const baseCooldown = proxyCooldownMs();
      if (staticProxy.failures >= this.maxFailures && baseCooldown > 0) {
        staticProxy.cooldownStrikes += 1;
        const cap = baseCooldown * 8;
        const backoff = Math.min(cap, baseCooldown * 2 ** Math.min(staticProxy.cooldownStrikes - 1, 6));
        staticProxy.cooldownUntil = Date.now() + backoff;
        console.warn(
          `[ProxyPool] Static proxy cooling down (${backoff}ms). Failure count: ${staticProxy.failures}/${this.maxFailures} for ${redacted}`
        );
      } else {
        console.warn(
          `[ProxyPool] Static proxy failed. Failure count: ${staticProxy.failures}/${this.maxFailures} for ${redacted}`
        );
      }
      return;
    }

    if (this.currentApiProxy && this.matchesProxy(this.currentApiProxy, proxyUrl)) {
      console.warn(`[ProxyPool] Dynamic API proxy failed: ${redacted}. Discarding cache.`);
      this.currentApiProxy = null;
      this.currentApiProxyFetchedAt = 0;
    }
  }

  /**
   * Mark a proxy URL as healthy after a successful request (clears failure/cooldown state).
   */
  public reportSuccess(proxyUrl: string): void {
    const staticProxy = this.findStaticProxy(proxyUrl);
    if (!staticProxy) return;
    staticProxy.failures = 0;
    staticProxy.cooldownUntil = 0;
    staticProxy.cooldownStrikes = 0;
  }

  /**
   * Reset all failures (e.g. at the start of a new collection sweep).
   */
  public resetFailures(): void {
    for (const proxy of this.staticProxies) {
      proxy.failures = 0;
      proxy.cooldownUntil = 0;
      proxy.cooldownStrikes = 0;
    }
    this.currentApiProxy = null;
    this.currentApiProxyFetchedAt = 0;
  }

  private isStaticProxyAvailable(proxy: ProxyItem, now: number): boolean {
    if (proxy.failures < this.maxFailures) return true;
    return proxy.cooldownUntil > 0 && now >= proxy.cooldownUntil;
  }

  private getNextStaticProxy(now: number): ProxyItem | null {
    const healthy = this.staticProxies.filter((proxy) => proxy.failures < this.maxFailures);
    if (healthy.length > 0) {
      healthy.sort((a, b) => a.lastUsed - b.lastUsed || a.lastUsedSeq - b.lastUsedSeq);
      return healthy[0] ?? null;
    }

    const halfOpen = this.staticProxies.filter(
      (proxy) => proxy.failures >= this.maxFailures && proxy.cooldownUntil > 0 && now >= proxy.cooldownUntil
    );
    if (halfOpen.length === 0) {
      return null;
    }
    halfOpen.sort((a, b) => a.cooldownUntil - b.cooldownUntil || a.lastUsed - b.lastUsed || a.lastUsedSeq - b.lastUsedSeq);
    return halfOpen[0] ?? null;
  }

  private findStaticProxy(proxyUrl: string): ProxyItem | undefined {
    const trimmed = proxyUrl.trim();
    if (!trimmed) return undefined;

    // 1. Exact raw URL match (preserves userinfo differentiation on shared gateways).
    const exactMatches = this.staticProxies.filter((p) => p.url === trimmed);
    if (exactMatches.length > 0) {
      return exactMatches.find((p) => p.failures < this.maxFailures) ?? exactMatches[0];
    }

    // 2. Canonicalized raw URL including credentials (e.g., default scheme/encoding differences).
    const normalizedInput = this.canonicalRawKey(trimmed);
    if (normalizedInput) {
      const canonicalMatches = this.staticProxies.filter((p) => this.canonicalRawKey(p.url) === normalizedInput);
      if (canonicalMatches.length > 0) {
        return canonicalMatches.find((p) => p.failures < this.maxFailures) ?? canonicalMatches[0];
      }
    }

    // 3. Fallback: credential-stripped server match only if input itself had no userinfo.
    if (!trimmed.includes("@")) {
      const serverMatches = this.staticProxies.filter((p) => this.parseProxyUrl(p.url)?.server === trimmed);
      if (serverMatches.length > 0) {
        return serverMatches.find((p) => p.failures < this.maxFailures) ?? serverMatches[0];
      }
    }
    return undefined;
  }

  private canonicalRawKey(proxyStr: string): string | null {
    try {
      const withScheme = proxyStr.includes("://") ? proxyStr : `http://${proxyStr}`;
      const url = new URL(withScheme);
      return `${url.protocol}//${url.username}:${url.password}@${url.host}`;
    } catch {
      return null;
    }
  }

  private matchesProxy(configuredProxy: string, reportedProxyUrl: string): boolean {
    if (configuredProxy === reportedProxyUrl) return true;
    const configuredKey = this.canonicalRawKey(configuredProxy);
    const reportedKey = this.canonicalRawKey(reportedProxyUrl);
    if (configuredKey && reportedKey && configuredKey === reportedKey) return true;
    if (!reportedProxyUrl.includes("@")) {
      return this.parseProxyUrl(configuredProxy)?.server === reportedProxyUrl;
    }
    return false;
  }

  private async fetchDynamicProxy(): Promise<string | null> {
    if (!this.proxyApiUrl) return null;
    const res = await fetch(this.proxyApiUrl, {
      signal: AbortSignal.timeout(DYNAMIC_PROXY_FETCH_TIMEOUT_MS)
    });
    if (!res.ok) {
      throw new Error(`Proxy API returned status ${res.status}`);
    }
    const text = (await res.text()).trim();
    if (!text) {
      throw new Error("Proxy API returned empty response");
    }
    if (text.startsWith("<")) {
      throw new Error("Proxy API returned HTML instead of a proxy URL");
    }

    let candidate: string | null = null;
    if (text.startsWith("{") || text.startsWith("[")) {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error("Proxy API returned malformed JSON");
      }
      candidate = extractProxyFromJson(json);
      if (!candidate) {
        throw new Error("Proxy API JSON response did not include a proxy URL");
      }
    } else {
      candidate = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
    }

    const normalized = candidate.includes("://") ? candidate : `http://${candidate}`;
    if (!this.parseProxyUrl(normalized)) {
      throw new Error(`Proxy API returned invalid proxy URL: ${redactProxyUrl(candidate)}`);
    }
    return normalized;
  }

  private parseProxyUrl(proxyStr: string): ParsedProxy | null {
    const trimmed = proxyStr.trim();
    if (!trimmed || /[\s<>{}]/.test(trimmed)) {
      return null;
    }
    const hasScheme = trimmed.includes("://");
    if (!hasScheme && !/:\d{1,5}$/.test(trimmed)) {
      return null;
    }
    try {
      const url = new URL(hasScheme ? trimmed : `http://${trimmed}`);
      if (!ALLOWED_PROXY_PROTOCOLS.has(url.protocol)) {
        return null;
      }
      if (!url.hostname || url.search || url.hash || (url.pathname && url.pathname !== "/")) {
        return null;
      }
      if (url.port !== "") {
        const port = Number(url.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          return null;
        }
      }
      const server = `${url.protocol}//${url.host}`;
      const username = url.username ? decodeURIComponent(url.username) : undefined;
      const password = url.password ? decodeURIComponent(url.password) : undefined;
      return { server, username, password };
    } catch {
      return null;
    }
  }
}
