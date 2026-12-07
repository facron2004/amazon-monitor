#!/usr/bin/env node
/**
 * Visual audit for the web console.
 *
 * Boots the API against a read-only snapshot of the product database, signs in
 * with a server-minted session, then walks every view and reports:
 *
 *   - table cells whose content spills past the cell box (layout overflow)
 *   - buttons whose label contrast against their own background is too low
 *
 * The production database is never written: the audit runs against a
 * VACUUM INTO copy inside the temp directory.
 *
 * Usage:
 *   node scripts/audit-web-visual.mjs [--db <path>] [--port <port>] [--only <keys>] [--keep] [--json]
 */

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SESSION_COOKIE = "amazon_monitor_session";
const OVERFLOW_TOLERANCE = 4;
const MIN_CONTRAST_RATIO = 2.5;

/**
 * Pro density budget (v4). The shell, the panels and the data tables must
 * stay inside these bounds, otherwise a view silently regresses into the
 * pre-upgrade spacing.
 */
const DENSITY_LIMITS = {
  rowHeight: 30,
  // Rows that carry a thumbnail or a stacked cell need two text lines plus
  // a 28px thumbnail; 52px is the measured floor for that layout.
  mediaRowHeight: 52,
  panelPadding: 14,
  topbarHeight: 48
};

/**
 * The density budget applies to the views rebuilt for v4. The remaining
 * views keep their legacy layout and are only checked for overflow and
 * contrast until they are reworked.
 */
const DENSITY_SCOPE = new Set([
  "overview",
  "categories",
  "keywords",
  "competitors",
  "action-center",
  "tasks"
]);
const ROLE_PRIORITY = ["admin", "owner", "developer", "operator", "viewer"];

export function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--keep" || arg === "--json") {
      parsed[arg.slice(2)] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      parsed[arg.replace(/^--/, "")] = next;
      i += 1;
    }
  }
  return parsed;
}

/**
 * Ask the OS for a free loopback port. A hardcoded port breaks as soon as
 * anything else on the machine holds it — on Windows even an unrelated
 * outbound connection can keep the local port from being bound (EACCES).
 */
export function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const freePort = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolvePort(freePort));
    });
  });
}

const args = parseArgs(process.argv.slice(2));
const dbPath = resolve(repoRoot, args.db ?? "data/amazon-monitor.sqlite");
const port = Number(args.port ?? await findFreePort());
const origin = "http://127.0.0.1:" + port;
const viewport = { width: 1600, height: 1000 };

export function escapeRegExp(value) {
  return value.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
}

export function parseTabs(source) {
  const tabs = [];
  const pattern = /\{\s*key:\s*"([^"]+)",\s*label:\s*"([^"]+)"/g;
  let match = pattern.exec(source);
  while (match !== null) {
    tabs.push({ key: match[1], label: match[2] });
    match = pattern.exec(source);
  }
  return tabs;
}

export function readTabs(sourcePath = resolve(repoRoot, "apps/web/src/constants/tabs.ts")) {
  return parseTabs(readFileSync(sourcePath, "utf8"));
}

function createSnapshot(source) {
  if (!existsSync(source)) {
    throw new Error("database not found: " + source);
  }
  const dir = mkdtempSync(join(tmpdir(), "amazon-monitor-visual-audit-"));
  const snapshot = join(dir, "snapshot.sqlite");
  const db = new DatabaseSync(source);
  try {
    db.exec("VACUUM INTO '" + snapshot.replace(/'/g, "''") + "'");
  } finally {
    db.close();
  }
  return { dir, snapshot };
}

export function selectTabs(tabs, only) {
  if (!only) return tabs;
  const wanted = new Set(
    String(only)
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
  );
  return tabs.filter((tab) => wanted.has(tab.key));
}

export function pickSessionUser(users) {
  return users.slice().sort((a, b) => {
    const left = ROLE_PRIORITY.indexOf(String(a.role));
    const right = ROLE_PRIORITY.indexOf(String(b.role));
    return (left < 0 ? 99 : left) - (right < 0 ? 99 : right);
  })[0];
}

function mintSession(snapshot) {
  const db = new DatabaseSync(snapshot);
  try {
    const users = db.prepare("SELECT id, role FROM users ORDER BY id ASC").all();
    if (users.length === 0) throw new Error("snapshot has no users");
    const user = pickSessionUser(users);
    const id = randomBytes(16).toString("hex");
    const token = id + "." + randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const now = new Date();
    db.prepare(
      "INSERT INTO sessions (id, user_id, token_hash, expires_at, ip, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(
      id,
      user.id,
      tokenHash,
      new Date(now.getTime() + 3600000).toISOString(),
      "127.0.0.1",
      "visual-audit",
      now.toISOString()
    );
    return { token, role: String(user.role) };
  } finally {
    db.close();
  }
}

function startApi(snapshot) {
  const child = spawn(process.execPath, ["--import", "tsx", "scripts/audit-web-visual-server.ts"], {
    cwd: repoRoot,
    env: Object.assign({}, process.env, {
      DB_PATH: snapshot,
      PORT: String(port),
      HOST: "127.0.0.1",
      ENABLE_CRON: "false",
      RUN_WORKER: "false",
      WEB_DIST_PATH: resolve(repoRoot, "apps/web/dist"),
      NODE_OPTIONS: "--no-warnings"
    }),
    stdio: ["ignore", "pipe", "pipe"]
  });
  const logs = [];
  child.stdout.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr.on("data", (chunk) => logs.push(String(chunk)));
  return { child, logs };
}

async function stopApi(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  const killer = setTimeout(() => child.kill("SIGKILL"), 5000);
  await exited;
  clearTimeout(killer);
}

function removeDirectory(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // The temp snapshot can stay locked briefly after the API process exits.
  }
}

async function waitForApi(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(origin + "/api/health");
      if (response.ok) return true;
    } catch {
      // the API is not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

export function resolveChromiumExecutable() {
  const candidates = [];
  try {
    candidates.push(chromium.executablePath());
  } catch {
    // playwright cannot resolve a browser path in this environment
  }
  const localRoot = join(process.env.LOCALAPPDATA ?? "", "ms-playwright");
  if (existsSync(localRoot)) {
    const dirs = readdirSync(localRoot).sort().reverse();
    for (const dir of dirs) {
      candidates.push(join(localRoot, dir, "chrome-headless-shell-win64", "chrome-headless-shell.exe"));
      candidates.push(join(localRoot, dir, "chrome-win", "chrome.exe"));
      candidates.push(join(localRoot, dir, "chrome-win64", "chrome.exe"));
    }
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return undefined;
}

const OVERFLOW_AUDIT = (tolerance) => {
  const findings = [];
  const cells = Array.from(document.querySelectorAll("table td, table th"));
  for (const cell of cells) {
    const style = getComputedStyle(cell);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const rect = cell.getBoundingClientRect();
    if (rect.width === 0) continue;
    const paddingRight = parseFloat(style.paddingRight) || 0;
    const limit = rect.right - paddingRight;
    for (const node of Array.from(cell.querySelectorAll("*"))) {
      const nodeStyle = getComputedStyle(node);
      if (nodeStyle.display === "none" || nodeStyle.visibility === "hidden") continue;
      if (nodeStyle.position === "absolute" || nodeStyle.position === "fixed") continue;
      const nodeRect = node.getBoundingClientRect();
      if (nodeRect.width === 0 && nodeRect.height === 0) continue;
      if (nodeRect.right > limit + tolerance) {
        findings.push({
          cell: (cell.innerText || "").replace(/\s+/g, " ").trim().slice(0, 80),
          overflowBy: Math.round(nodeRect.right - limit),
          element: node.tagName.toLowerCase() + "." + String(node.className || "").split(" ").filter(Boolean).slice(0, 2).join(".")
        });
        break;
      }
    }
  }
  return findings;
};

const CONTRAST_AUDIT = (minRatio) => {
  const parseColor = (value) => {
    const match = String(value).match(/rgba?\(([^)]+)\)/);
    if (!match) return null;
    const parts = match[1].split(/[,/]/).map((part) => part.trim());
    const r = Number(parts[0]);
    const g = Number(parts[1]);
    const b = Number(parts[2]);
    const a = parts.length > 3 ? Number(parts[3]) : 1;
    if ([r, g, b].some((n) => Number.isNaN(n))) return null;
    return { r, g, b, a: Number.isNaN(a) ? 1 : a };
  };
  const channel = (value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const luminance = (color) => 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
  const blend = (top, bottom) => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1
  });
  const ratio = (a, b) => {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const backgroundOf = (element) => {
    const layers = [];
    let node = element;
    while (node && node.nodeType === 1) {
      const style = getComputedStyle(node);
      const color = parseColor(style.backgroundColor);
      if (color && color.a > 0) layers.push(color);
      if (color && color.a >= 0.999) break;
      node = node.parentElement;
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i -= 1) base = blend(layers[i], base);
    return base;
  };
  const opacityOf = (element) => {
    let value = 1;
    let node = element;
    while (node && node.nodeType === 1) {
      const style = getComputedStyle(node);
      const opacity = Number(style.opacity);
      if (!Number.isNaN(opacity)) value *= opacity;
      node = node.parentElement;
    }
    return value;
  };

  const findings = [];
  const buttons = Array.from(document.querySelectorAll("button, .el-button, a[role='button'], [role='button']"));
  for (const button of buttons) {
    if (button.disabled || button.getAttribute("aria-disabled") === "true") continue;
    if (button.classList.contains("is-disabled")) continue;
    const style = getComputedStyle(button);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const label = (button.innerText || "").replace(/\s+/g, " ").trim();
    if (!label) continue;

    // Measure the element that actually renders the label text. The previous
    // "last descendant without text children" rule picked decorative leaves
    // (progress bars, icons), whose transparent colour yields a meaningless
    // 1:1 ratio instead of the text contrast.
    const textOwners = [];
    for (const node of [button, ...button.querySelectorAll("*")]) {
      const nodeStyle = getComputedStyle(node);
      if (nodeStyle.display === "none" || nodeStyle.visibility === "hidden") continue;
      const ownsText = Array.from(node.childNodes).some(
        (child) => child.nodeType === 3 && String(child.textContent || "").trim()
      );
      if (ownsText) textOwners.push(node);
    }
    const carrier = textOwners.length > 0 ? textOwners[textOwners.length - 1] : button;

    const foreground = parseColor(getComputedStyle(carrier).color);
    if (!foreground || foreground.a === 0) continue;
    const background = backgroundOf(carrier);
    const alpha = foreground.a * opacityOf(carrier);
    if (alpha === 0) continue;
    const solid = blend({ r: foreground.r, g: foreground.g, b: foreground.b, a: alpha }, background);
    const score = ratio(solid, background);
    if (score < minRatio) {
      findings.push({
        label: label.slice(0, 40),
        ratio: Number(score.toFixed(2)),
        color: getComputedStyle(carrier).color,
        background: "rgb(" + Math.round(background.r) + ", " + Math.round(background.g) + ", " + Math.round(background.b) + ")",
        element: carrier.tagName.toLowerCase() + "." + String(carrier.className || "").split(" ").filter(Boolean).slice(0, 2).join(".")
      });
    }
  }
  return findings;
};

const DENSITY_AUDIT = (limits) => {
  const findings = [];

  const rows = Array.from(document.querySelectorAll("table tbody tr"));
  for (const row of rows) {
    const style = getComputedStyle(row);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const rect = row.getBoundingClientRect();
    if (rect.height === 0) continue;
    // A rank matrix is a grid of context cells, not a data table.
    if (row.closest(".rank-matrix-table")) continue;
    // Rows that carry a thumbnail or a stacked cell are allowed to be taller.
    const isMedia = row.querySelector("img, .ap-cell--stack") !== null;
    const budget = isMedia ? limits.mediaRowHeight : limits.rowHeight;
    if (rect.height > budget) {
      findings.push({
        kind: "row-height",
        element: "tr",
        actual: Math.round(rect.height),
        limit: budget,
        detail: (row.innerText || "").replace(/\s+/g, " ").trim().slice(0, 60)
      });
    }
  }

  const panels = Array.from(document.querySelectorAll(".panel, .ap-panel"));
  for (const panel of panels) {
    const style = getComputedStyle(panel);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const worst = Math.max(parseFloat(style.paddingTop) || 0, parseFloat(style.paddingBottom) || 0);
    if (worst > limits.panelPadding) {
      findings.push({
        kind: "panel-padding",
        element: String(panel.className || "panel").split(" ").slice(0, 2).join("."),
        actual: Math.round(worst),
        limit: limits.panelPadding
      });
    }
  }

  const topbar = document.querySelector(".topbar");
  if (topbar) {
    const rect = topbar.getBoundingClientRect();
    if (rect.height > limits.topbarHeight) {
      findings.push({
        kind: "topbar-height",
        element: ".topbar",
        actual: Math.round(rect.height),
        limit: limits.topbarHeight
      });
    }
  }

  return findings;
};

async function openView(page, label) {
  const span = page
    .locator(".sidebar nav button span")
    .filter({ hasText: new RegExp("^" + escapeRegExp(label) + "$") });
  if ((await span.count()) === 0) return false;
  await span.first().click();
  await page.waitForFunction(
    () => {
      const state = document.querySelector(".view-state");
      if (!state) return false;
      return state.getAttribute("aria-busy") !== "true" && !state.querySelector(".view-state__loading");
    },
    undefined,
    { timeout: 120000 }
  );
  await page.waitForTimeout(700);
  return true;
}

async function main() {
  const tabs = selectTabs(readTabs(), args.only);
  const { dir, snapshot } = createSnapshot(dbPath);
  const session = mintSession(snapshot);
  const api = startApi(snapshot);
  const report = {
    generatedAt: new Date().toISOString(),
    database: dbPath,
    viewport,
    role: session.role,
    views: []
  };

  let browser;
  try {
    const healthy = await waitForApi(120000);
    if (!healthy) {
      throw new Error("API did not become healthy:\n" + api.logs.join("").slice(-2000));
    }

    browser = await chromium.launch({
      headless: true,
      executablePath: resolveChromiumExecutable()
    });
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    await context.addCookies([
      { name: SESSION_COOKIE, value: session.token, domain: "127.0.0.1", path: "/" }
    ]);
    const page = await context.newPage();

    await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForSelector(".sidebar", { timeout: 60000 });

    // Negative control: with this flag the audit injects a knowingly unreadable
    // button. A green run then proves the contrast gate can still fail instead of
    // silently measuring nothing.
    if (process.env.AUDIT_INJECT_CONTRAST_PROBE === "1") {
      await page.evaluate(() => {
        const probe = document.createElement("button");
        probe.textContent = "AUDIT CONTRAST PROBE";
        probe.style.cssText = "color:#f8f8f8;background:#ffffff;padding:4px;position:fixed;left:0;top:0;z-index:1";
        document.body.appendChild(probe);
      });
    }

    for (const tab of tabs) {
      const opened = await openView(page, tab.label).catch(() => false);
      if (!opened) {
        report.views.push({ key: tab.key, label: tab.label, skipped: true, overflow: [], contrast: [], density: [] });
        continue;
      }
      const overflow = await page.evaluate(OVERFLOW_AUDIT, OVERFLOW_TOLERANCE);
      const contrast = await page.evaluate(CONTRAST_AUDIT, MIN_CONTRAST_RATIO);
      const density = DENSITY_SCOPE.has(tab.key)
        ? await page.evaluate(DENSITY_AUDIT, DENSITY_LIMITS)
        : [];
      report.views.push({ key: tab.key, label: tab.label, overflow, contrast, density });
    }
    if (tabs.length > 0 && report.views.every((view) => view.skipped)) {
      throw new Error("No requested views could be opened; the audit has no visual coverage");
    }
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopApi(api.child);
    if (!args.keep) removeDirectory(dir);
  }

  const totals = report.views.reduce(
    (acc, view) => {
      acc.overflow += view.overflow.length;
      acc.contrast += view.contrast.length;
      acc.density += view.density.length;
      return acc;
    },
    { overflow: 0, contrast: 0, density: 0 }
  );

  if (args.json) {
    console.log(JSON.stringify(Object.assign({ totals }, report), null, 2));
  } else {
    if (report.error) {
      console.log("ERROR " + report.error);
    }
    for (const view of report.views) {
      if (view.skipped) {
        console.log("- " + view.label + ": skipped");
        continue;
      }
      console.log("- " + view.label + ": overflow=" + view.overflow.length + " contrast=" + view.contrast.length + " density=" + view.density.length);
      for (const finding of view.overflow) {
        console.log("    [overflow] +" + finding.overflowBy + "px " + finding.element + " | " + finding.cell);
      }
      for (const finding of view.contrast) {
        console.log(
          "    [contrast] ratio=" + finding.ratio + " " + finding.element + " | " + finding.label + " | " + finding.color + " on " + finding.background
        );
      }
      for (const finding of view.density) {
        console.log(
          "    [density] " + finding.kind + "=" + finding.actual + "px (limit " + finding.limit + "px) " + finding.element + (finding.detail ? " | " + finding.detail : "")
        );
      }
    }
    console.log("");
    if (report.error) {
      console.log("AUDIT FAILED — no valid findings were collected");
    } else {
      console.log("FINDINGS overflow=" + totals.overflow + " contrast=" + totals.contrast + " density=" + totals.density);
    }
  }

  process.exitCode = totals.overflow + totals.contrast + totals.density > 0 || report.error ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    process.exitCode = 1;
  });
}
