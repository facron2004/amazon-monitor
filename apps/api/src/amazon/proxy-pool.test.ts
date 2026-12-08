import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProxyPool, ProxyPoolExhaustedError, redactProxyUrl } from "./proxy-pool.js";

describe("ProxyPool", () => {
  beforeEach(() => {
    ProxyPool.resetInstance();
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "");
    vi.stubEnv("AMAZON_COLLECT_PROXY_API", "");
    vi.stubEnv("AMAZON_COLLECT_PROXY_MAX_FAILURES", "2");
    vi.stubEnv("AMAZON_COLLECT_PROXY_COOLDOWN_MS", "120000");
    vi.stubEnv("AMAZON_COLLECT_PROXY_TTL_MS", "300000");
    vi.stubEnv("AMAZON_COLLECT_PROXY_FAIL_CLOSED", "false");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("returns null if no proxies configured", async () => {
    const pool = ProxyPool.getInstance();
    const proxy = await pool.getProxy();
    expect(proxy).toBeNull();
  });

  it("rotates static proxies in a least-recently-used round robin", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "http://proxy1:8080,http://proxy2:8080");
    const pool = ProxyPool.getInstance();

    const p1 = await pool.getProxy();
    const p2 = await pool.getProxy();
    const p3 = await pool.getProxy();

    expect(p1?.server).toBe("http://proxy1:8080");
    expect(p2?.server).toBe("http://proxy2:8080");
    expect(p3?.server).toBe("http://proxy1:8080");
  });

  it("correctly parses credentials", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "http://user:pass@proxy1:8080");
    const pool = ProxyPool.getInstance();

    const p = await pool.getProxy();
    expect(p?.server).toBe("http://proxy1:8080");
    expect(p?.username).toBe("user");
    expect(p?.password).toBe("pass");
  });

  it("disables static proxies after max failures is reached", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "http://proxy1:8080,http://proxy2:8080");
    const pool = ProxyPool.getInstance();

    // Report 2 failures for proxy1 (max failures is 2)
    pool.reportFailure("http://proxy1:8080");
    pool.reportFailure("http://proxy1:8080");

    // Only proxy2 should be returned now
    const p1 = await pool.getProxy();
    const p2 = await pool.getProxy();

    expect(p1?.server).toBe("http://proxy2:8080");
    expect(p2?.server).toBe("http://proxy2:8080");
  });

  it("handles dynamic proxy from API and discards on failure", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXY_API", "http://my-proxy-api.com/get");
    
    let fetchCallCount = 0;
    const mockFetch = vi.fn().mockImplementation(async () => {
      fetchCallCount++;
      return {
        ok: true,
        text: async () => `http://dynamic-ip-${fetchCallCount}:8080`
      };
    });
    vi.stubGlobal("fetch", mockFetch);

    const pool = ProxyPool.getInstance();

    const p1 = await pool.getProxy();
    const p2 = await pool.getProxy(); // uses cache

    expect(p1?.server).toBe("http://dynamic-ip-1:8080");
    expect(p2?.server).toBe("http://dynamic-ip-1:8080");
    expect(fetchCallCount).toBe(1);

    // Report failure
    pool.reportFailure("http://dynamic-ip-1:8080");

    const p3 = await pool.getProxy(); // should fetch again
    expect(p3?.server).toBe("http://dynamic-ip-2:8080");
    expect(fetchCallCount).toBe(2);
  });

  it("matches static proxies by exact raw URL so shared gateways do not misattribute failures and redacts logs", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "http://s1:secret1@gw.proxy:8080,http://s2:secret2@gw.proxy:8080");
    vi.stubEnv("AMAZON_COLLECT_PROXY_MAX_FAILURES", "1");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pool = ProxyPool.getInstance();

    pool.reportFailure("http://s2:secret2@gw.proxy:8080");
    const chosen = await pool.getProxy();

    expect(chosen?.username).toBe("s1");
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("secret2");
    expect(redactProxyUrl("http://s2:secret2@gw.proxy:8080")).toBe("http://gw.proxy:8080");
  });

  it("cools down failing static proxies with exponential backoff and half-open recovery via reportSuccess", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "http://proxy1:8080");
    vi.stubEnv("AMAZON_COLLECT_PROXY_MAX_FAILURES", "1");
    vi.stubEnv("AMAZON_COLLECT_PROXY_COOLDOWN_MS", "10000");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pool = ProxyPool.getInstance();

    pool.reportFailure("http://proxy1:8080");
    expect(pool.getDiagnostics().coolingDownStaticProxies).toBe(1);
    expect(pool.getDiagnostics().activeStaticProxies).toBe(0);
    await expect(pool.getProxy()).resolves.toBeNull();

    vi.advanceTimersByTime(10_000);
    expect(pool.getDiagnostics().coolingDownStaticProxies).toBe(0);
    expect(pool.getDiagnostics().activeStaticProxies).toBe(1);
    await expect(pool.getProxy()).resolves.toMatchObject({ server: "http://proxy1:8080" });

    // Half-open probe fails -> backoff doubles to 20s.
    pool.reportFailure("http://proxy1:8080");
    vi.advanceTimersByTime(15_000);
    await expect(pool.getProxy()).resolves.toBeNull();
    vi.advanceTimersByTime(5_000);
    await expect(pool.getProxy()).resolves.toMatchObject({ server: "http://proxy1:8080" });

    // Recovery succeeds -> failures cleared.
    pool.reportSuccess("http://proxy1:8080");
    expect(pool.getDiagnostics().activeStaticProxies).toBe(1);
    await expect(pool.getProxy()).resolves.toMatchObject({ server: "http://proxy1:8080" });
  });

  it("deduplicates concurrent dynamic API proxy fetches, validates payloads, and rotates after TTL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    vi.stubEnv("AMAZON_COLLECT_PROXY_API", "http://my-proxy-api.com/get");
    vi.stubEnv("AMAZON_COLLECT_PROXY_TTL_MS", "30000");
    let count = 0;
    const mockFetch = vi.fn().mockImplementation(async () => {
      count += 1;
      return { ok: true, text: async () => `http://dyn-${count}:8080` };
    });
    vi.stubGlobal("fetch", mockFetch);

    const pool = ProxyPool.getInstance();
    const [a, b, c] = await Promise.all([pool.getProxy(), pool.getProxy(), pool.getProxy()]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(a?.server).toBe("http://dyn-1:8080");
    expect(b?.server).toBe("http://dyn-1:8080");
    expect(c?.server).toBe("http://dyn-1:8080");

    // TTL expiry rotates on next request.
    vi.advanceTimersByTime(30_000);
    const d = await pool.getProxy();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(d?.server).toBe("http://dyn-2:8080");
  });

  it("rejects malformed dynamic API payloads and throws ProxyPoolExhaustedError in fail-closed mode", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXY_API", "http://my-proxy-api.com/get");
    vi.stubEnv("AMAZON_COLLECT_PROXY_FAIL_CLOSED", "true");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      text: async () => '{"error":"rate limited"}'
    }));

    const pool = ProxyPool.getInstance();
    expect(pool.getDiagnostics().failClosed).toBe(true);
    await expect(pool.getProxy()).rejects.toThrow(ProxyPoolExhaustedError);
    expect(pool.getDiagnostics().dynamicApiFailureCount).toBe(1);
  });
});
