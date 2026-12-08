import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProxyPool } from "./proxy-pool.js";

/**
 * The proxy pool used to fall back to a direct connection silently when every configured
 * proxy was dead — the collection then talked to Amazon from the server's real IP with no
 * signal at all. These tests pin the replacement behaviour: counters for diagnostics and a
 * rate-limited warning (the launch behaviour itself is intentionally unchanged).
 */
describe("ProxyPool exhaustion diagnostics", () => {
  beforeEach(() => {
    ProxyPool.resetInstance();
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "");
    vi.stubEnv("AMAZON_COLLECT_PROXY_API", "");
    vi.stubEnv("AMAZON_COLLECT_PROXY_MAX_FAILURES", "1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("does not warn when no proxy is configured at all (direct mode is the documented setup)", async () => {
    const pool = ProxyPool.getInstance();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(pool.getProxy()).resolves.toBeNull();

    const diagnostics = pool.getDiagnostics();
    expect(diagnostics.directConnectionRequests).toBe(1);
    expect(diagnostics.exhaustedEvents).toBe(0);
    expect(diagnostics.lastExhaustedAt).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("counts and warns when every configured static proxy has failed", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "http://proxy1:8080,http://proxy2:8080");
    const pool = ProxyPool.getInstance();
    pool.reportFailure("http://proxy1:8080");
    pool.reportFailure("http://proxy2:8080");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(pool.getProxy()).resolves.toBeNull();

    const diagnostics = pool.getDiagnostics();
    expect(diagnostics.configuredStaticProxies).toBe(2);
    expect(diagnostics.activeStaticProxies).toBe(0);
    expect(diagnostics.coolingDownStaticProxies).toBe(2);
    expect(diagnostics.failClosed).toBe(false);
    expect(diagnostics.exhaustedEvents).toBe(1);
    expect(diagnostics.lastExhaustedAt).not.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain("Proxy pool exhausted");
    expect(message).toContain("WITHOUT a proxy");
    expect(message).toContain("activeStatic=0/2");
  });

  it("rate-limits the warning while still counting every exhaustion", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "http://proxy1:8080");
    const pool = ProxyPool.getInstance();
    pool.reportFailure("http://proxy1:8080");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await pool.getProxy();
    await pool.getProxy();
    await pool.getProxy();

    expect(pool.getDiagnostics().exhaustedEvents).toBe(3);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("counts a dynamic proxy API failure as an exhaustion", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXY_API", "http://proxy-api.invalid/get");
    const pool = ProxyPool.getInstance();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED")));

    await expect(pool.getProxy()).resolves.toBeNull();

    const diagnostics = pool.getDiagnostics();
    expect(diagnostics.dynamicApiConfigured).toBe(true);
    expect(diagnostics.dynamicApiFailureCount).toBe(1);
    expect(diagnostics.exhaustedEvents).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
  });

  it("keeps the pool usable again after resetFailures even though counters stay cumulative", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "http://proxy1:8080");
    const pool = ProxyPool.getInstance();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    pool.reportFailure("http://proxy1:8080");
    await pool.getProxy();

    pool.resetFailures();
    const proxy = await pool.getProxy();

    expect(proxy?.server).toBe("http://proxy1:8080");
    expect(pool.getDiagnostics().activeStaticProxies).toBe(1);
    expect(pool.getDiagnostics().exhaustedEvents).toBe(1);
  });
});
