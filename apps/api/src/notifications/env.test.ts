import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ALLOWED_ENV_KEYS, loadEnv } from "./env.js";

const envExamplePath = fileURLToPath(new URL("../../../../.env.example", import.meta.url));

const envKeys = ["AMAZON_MONITOR_ENV_FILE", "SMTP_HOST", "SMTP_USER", "SMTP_FROM"] as const;
const originalValues = new Map(envKeys.map((key) => [key, process.env[key]]));
const temporaryRoots: string[] = [];

afterEach(() => {
  temporaryRoots.splice(0).forEach((root) => rmSync(root, { force: true, recursive: true }));
  for (const key of envKeys) {
    const original = originalValues.get(key);
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
});

describe("environment loading", () => {
  it("loads SMTP values from the desktop-provided env path", () => {
    const root = mkdtempSync(join(tmpdir(), "amazon-monitor-api-env-"));
    temporaryRoots.push(root);
    const envPath = join(root, ".env");
    writeFileSync(envPath, [
      "SMTP_HOST=smtp.desktop.test",
      "SMTP_USER=sender@desktop.test",
      "SMTP_FROM=sender@desktop.test",
      "UNSAFE_NOT_ALLOWED=should-not-load",
    ].join("\n"));
    envKeys.forEach((key) => delete process.env[key]);
    process.env.AMAZON_MONITOR_ENV_FILE = envPath;

    loadEnv();

    expect(process.env.SMTP_HOST).toBe("smtp.desktop.test");
    expect(process.env.SMTP_USER).toBe("sender@desktop.test");
    expect(process.env.SMTP_FROM).toBe("sender@desktop.test");
    expect(process.env.UNSAFE_NOT_ALLOWED).toBeUndefined();
  });

  it("whitelists every configuration key documented in .env.example", () => {
    const documented = new Set<string>();
    for (const line of readFileSync(envExamplePath, "utf-8").split(/\r?\n/)) {
      const match = /^#?\s*([A-Z][A-Z0-9_]{2,})\s*=/.exec(line);
      if (match) documented.add(match[1]);
    }

    // A key the template documents but the whitelist drops is silently ignored by
    // loadEnv(), which turns a documented knob into a no-op.
    expect([...documented].filter((key) => !ALLOWED_ENV_KEYS.has(key))).toEqual([]);
  });

  it("whitelists every crawler and retention env var referenced in amazon modules", () => {
    const amazonDir = fileURLToPath(new URL("../amazon", import.meta.url));
    const files = readdirSync(amazonDir).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    const referenced = new Set<string>();
    for (const file of files) {
      const content = readFileSync(join(amazonDir, file), "utf-8");
      for (const match of content.matchAll(/process\.env\.((?:AMAZON|PLAYWRIGHT)_[A-Z0-9_]+)/g)) {
        referenced.add(match[1]);
      }
      for (const match of content.matchAll(/intEnv\(\s*"((?:AMAZON|PLAYWRIGHT)_[A-Z0-9_]+)"/g)) {
        referenced.add(match[1]);
      }
    }
    expect([...referenced].filter((key) => !ALLOWED_ENV_KEYS.has(key))).toEqual([]);
  });
});
