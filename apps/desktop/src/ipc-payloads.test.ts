import { describe, expect, it } from "vitest";
import {
  assertOAuthUrl,
  normalizeModelBaseUrl,
  parseExportRequest,
  parseModelConnectionInput,
  sanitizeExportFileName
} from "./ipc-payloads.js";

describe("sanitizeExportFileName", () => {
  it("replaces characters Windows rejects and strips trailing dots/spaces", () => {
    expect(sanitizeExportFileName('report<>:"/\\|?*2026')).toBe("report_________2026");
    expect(sanitizeExportFileName("report 2026. ")).toBe("report 2026");
  });

  it("drops control characters instead of letting them reach the save dialog", () => {
    expect(sanitizeExportFileName("report\n2026\u0000.csv")).toBe("report_2026_.csv");
  });

  it("neutralises Windows reserved device names", () => {
    expect(sanitizeExportFileName("CON")).toBe("_CON");
    expect(sanitizeExportFileName("con.txt")).toBe("_con.txt");
    expect(sanitizeExportFileName("COM1")).toBe("_COM1");
  });

  it("rejects names that are empty or only dots after sanitising", () => {
    expect(sanitizeExportFileName("...")).toBe("");
    expect(sanitizeExportFileName("   ")).toBe("");
    expect(() => parseExportRequest({ content: "x", suggestedName: ".." })).toThrow("Invalid export filename");
  });

  it("keeps a normal name untouched and caps the length", () => {
    expect(sanitizeExportFileName("daily-report-2026-12-05.md")).toBe("daily-report-2026-12-05.md");
    expect(sanitizeExportFileName("a".repeat(400))).toHaveLength(120);
  });
});

describe("parseExportRequest", () => {
  it("returns the sanitised payload", () => {
    expect(parseExportRequest({ content: "body", suggestedName: "x.md" })).toEqual({
      content: "body",
      suggestedName: "x.md"
    });
  });

  it("rejects non-object and wrong-shaped payloads", () => {
    for (const value of [null, "x", 42, [], { content: 1, suggestedName: "x" }, { content: "x" }]) {
      expect(() => parseExportRequest(value)).toThrow("Invalid export request");
    }
  });
});

describe("normalizeModelBaseUrl", () => {
  it("accepts plain http(s) endpoints and keeps them verbatim", () => {
    expect(normalizeModelBaseUrl("https://api.openai.com/v1")).toBe("https://api.openai.com/v1");
    expect(normalizeModelBaseUrl("http://127.0.0.1:11434/v1")).toBe("http://127.0.0.1:11434/v1");
    expect(normalizeModelBaseUrl("")).toBeNull();
    expect(normalizeModelBaseUrl(null)).toBeNull();
  });

  it("rejects non-http schemes and embedded credentials", () => {
    expect(() => normalizeModelBaseUrl("file:///etc/passwd")).toThrow("http(s)");
    expect(() => normalizeModelBaseUrl("javascript:alert(1)")).toThrow("http(s)");
    expect(() => normalizeModelBaseUrl("https://user:pass@api.openai.com/v1")).toThrow("credentials");
    expect(() => normalizeModelBaseUrl("not a url")).toThrow("Invalid model base URL");
  });
});

describe("parseModelConnectionInput", () => {
  it("normalises a valid connection", () => {
    expect(parseModelConnectionInput({
      name: "  Primary  ",
      provider: "openai",
      apiMode: "responses",
      baseUrl: " https://api.openai.com/v1 ",
      primaryModel: " gpt-5 ",
      fallbackModel: "",
      reasoningEnabled: true,
      apiKey: "sk-test"
    })).toEqual({
      id: undefined,
      name: "Primary",
      provider: "openai",
      apiMode: "responses",
      baseUrl: "https://api.openai.com/v1",
      primaryModel: "gpt-5",
      fallbackModel: null,
      reasoningEnabled: true,
      apiKey: "sk-test"
    });
  });

  it("rejects unknown providers, empty names and oversized text", () => {
    const base = { name: "n", provider: "openai", apiMode: "responses", primaryModel: "m" };
    expect(() => parseModelConnectionInput({ ...base, provider: "anthropic" })).toThrow("Invalid model connection");
    expect(() => parseModelConnectionInput({ ...base, name: "   " })).toThrow("Invalid model connection");
    expect(() => parseModelConnectionInput({ ...base, primaryModel: "m".repeat(600) })).toThrow("Invalid model connection");
    expect(() => parseModelConnectionInput(null)).toThrow("Invalid model connection");
  });
});

describe("assertOAuthUrl", () => {
  it("allows the two official OAuth hosts over https", () => {
    expect(() => assertOAuthUrl("https://chatgpt.com/auth/callback?code=1")).not.toThrow();
    expect(() => assertOAuthUrl("https://auth.openai.com/authorize")).not.toThrow();
  });

  it("rejects other hosts and schemes", () => {
    expect(() => assertOAuthUrl("https://chatgpt.com.evil.tld/auth")).toThrow("untrusted");
    expect(() => assertOAuthUrl("http://chatgpt.com/auth")).toThrow("untrusted");
    expect(() => assertOAuthUrl("https://evil.tld/")).toThrow("untrusted");
  });
});
