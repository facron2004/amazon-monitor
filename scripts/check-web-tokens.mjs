#!/usr/bin/env node
/**
 * Hardcoded colour gate for the web console.
 *
 * The design tokens in apps/web/src/styles/tokens.css own every colour in
 * the product. This script scans every .vue and .css file under
 * values and fails when a NEW one appears.
 *
 * Known offenders are tracked in scripts/web-token-baseline.json so the
 * gate can be introduced without rewriting every screen at once. Run
 * with --update to refresh the baseline after an intentional cleanup.
 *
 * Usage:
 *   node scripts/check-web-tokens.mjs [--update] [--json]
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const webSrc = join(repoRoot, "apps/web/src");
const baselinePath = join(repoRoot, "scripts/web-token-baseline.json");

const args = process.argv.slice(2);
const shouldUpdate = args.includes("--update");
const asJson = args.includes("--json");

/** Colours that are always allowed: pure surfaces and shadow alphas. */
const ALWAYS_ALLOWED = new Set(["#fff", "#ffffff", "#000", "#000000"]);

/**
 * Files that legitimately own raw colour values: the token file defines
 * the palette, and the Element Plus ramp has to stay literal because
 * Element Plus derives its own shades from it.
 */
const LITERAL_OWNERS = new Set(["styles/tokens.css"]);

const LITERAL_VALUES = new Map([
  ["styles/apple-theme.css", new Set(["#4aa8ff", "#0062cc", "#8cc2ff", "#bcdcff", "#ecf5ff"])]
]);

function resolve(value) {
  return value;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(vue|css)$/.test(entry)) out.push(path);
  }
  return out;
}

function scan() {
  const findings = [];
  for (const file of walk(webSrc)) {
    const rel = relative(webSrc, file).replace(/\\/g, "/");
    if (LITERAL_OWNERS.has(rel)) continue;
    const allowedHere = LITERAL_VALUES.get(rel) ?? new Set();
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const match of line.matchAll(/#([0-9a-fA-F]{3,8})\b/g)) {
        const raw = match[0].toLowerCase();
        if (ALWAYS_ALLOWED.has(raw)) continue;
        if (allowedHere.has(raw)) continue;
        findings.push({
          file: "apps/web/src/" + rel,
          line: index + 1,
          value: raw,
          text: line.trim().slice(0, 120)
        });
      }
    });
  }
  return findings;
}

function keyOf(finding) {
  return finding.file + ":" + finding.line + ":" + finding.value;
}

const findings = scan();
const keys = new Set(findings.map(keyOf));

let baseline = [];
if (existsSync(baselinePath)) {
  try {
    baseline = JSON.parse(readFileSync(baselinePath, "utf8")).findings ?? [];
  } catch {
    baseline = [];
  }
}
const baselineKeys = new Set(baseline.map((entry) => entry.file + ":" + entry.line + ":" + entry.value));

const regressions = findings.filter((finding) => !baselineKeys.has(keyOf(finding)));

if (shouldUpdate) {
  writeFileSync(
    baselinePath,
    JSON.stringify({ updatedAt: new Date().toISOString(), findings }, null, 2) + "\n",
    "utf8"
  );
  console.log("baseline updated: " + findings.length + " known offenders");
  process.exit(0);
}

if (asJson) {
  console.log(JSON.stringify({ total: findings.length, regressions }, null, 2));
} else {
  console.log("scanned: apps/web/src/**/*.{vue,css}");
  console.log("hardcoded colours found: " + findings.length + " (" + baselineKeys.size + " baselined)");
  if (regressions.length === 0) {
    console.log("OK no new hardcoded colours");
  } else {
    console.log("FAIL " + regressions.length + " new hardcoded colour(s):");
    for (const finding of regressions) {
      console.log("  " + finding.file + ":" + finding.line + "  " + finding.value + "  " + finding.text);
    }
  }
}

process.exit(regressions.length === 0 ? 0 : 1);
