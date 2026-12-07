import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import type { CategoryMonitor, KeywordMonitor } from "@amazon-monitor/shared";
import { timeoutMs } from "./config.js";

/**
 * Localized CAPTCHA / soft-block phrases seen on Amazon across the marketplaces
 * this project supports (en/de/fr/es/it/ja). Keeping detection in one pure,
 * unit-testable classifier means a localized block is recognized as a block —
 * NOT misread as "no review cards", which used to trigger retries that
 * hammered the page and bypassed the pipeline's cooldown + circuit breaker.
 */
const BLOCKED_TEXT_PATTERNS: readonly RegExp[] = [
  // English
  /enter the characters you see below/i,
  /type the characters you see in this image/i,
  /make sure you'?re not a robot/i,
  /automated access/i,
  /click the button below to continue shopping/i,
  /sorry,?\s*you (?:are|'re) not allowed to see this page/i,
  // German
  /geben sie (?:die )?(?:unten )?(?:angezeigten )?zeichen/i,
  /sind sie ein roboter/i,
  /automatisierter zugriff/i,
  /entschuldigung,?\s*sie dürfen diese seite nicht/i,
  // French
  /saisissez les caractères/i,
  /entrez les caractères/i,
  /vous n'?êtes pas un robot/i,
  /accès automatisé/i,
  /désolé,?\s*vous n'?êtes pas autorisé à voir cette page/i,
  // Spanish
  /introduce los caracteres/i,
  /ingrese los caracteres/i,
  /no eres un robot/i,
  /acceso automatizado/i,
  /lo sentimos,?\s*no tienes permiso para ver esta página/i,
  // Italian
  /inserisci i caratteri/i,
  /non sei un robot/i,
  /accesso automatizzato/i,
  /siamo spiacenti,?\s*non è consentito visualizzare questa pagina/i,
  // Japanese
  /下の文字を入力/i,
  /ロボットではありません/i,
  /自動アクセス/i,
  /このページはご覧いただけません/i
];

/**
 * Amazon's interactive "are you a human" gate. This is NOT the classic
 * captcha-character page: it renders a normal Amazon chrome with a checkbox
 * challenge in the middle of an otherwise empty document.
 *
 *   Check the box to continue.
 *   [ ] I am human
 *   ( Continue shopping )
 *
 * None of the classic captcha phrases appear, so before this group existed the
 * gate read as "navigation succeeded, cards just haven't rendered yet" and the
 * collector burned the full navigation timeout on every attempt (90s × 3
 * attempts, plus the home-page fallback that navigates four times) before the
 * job was finally killed at the worker's 10-minute deadline — with every
 * scraped byte thrown away.
 *
 * The gate phrase alone is unambiguous. The human/continue labels are matched
 * as a pair so ordinary page copy can never trip the classifier on its own.
 */
const ROBOT_CHECK_GATE_PATTERNS: readonly RegExp[] = [
  /check the box to continue/i,
  /aktivieren sie das kontrollk[aä]stchen,? um fortzufahren/i,
  /cochez la case pour continuer/i,
  /marca (?:la )?casilla para continuar/i,
  /seleziona la casella per continuare/i,
  /チェックボックス.*(?:続行|次へ)/i
];

const ROBOT_CHECK_HUMAN_PATTERNS: readonly RegExp[] = [
  /i am human/i,
  /ich bin (?:ein )?mensch/i,
  /je suis (?:un )?(?:être )?humain/i,
  /soy (?:un )?humano/i,
  /sono (?:un essere )?umano/i,
  /私は人間/i
];

const ROBOT_CHECK_CONTINUE_PATTERNS: readonly RegExp[] = [
  /continue shopping/i,
  /einkauf fortsetzen/i,
  /continuer mes achats/i,
  /seguir comprando/i,
  /continua lo shopping/i,
  /買い物を続ける/i
];

/** Titles Amazon uses for the challenge gate. */
const BLOCKED_TITLE_PATTERNS: readonly RegExp[] = [
  /robot check/i,
  /bots? cannot access/i,
  /are you a human/i,
  /sorry,? something went wrong/i
];

/** Pure classifier for the interactive challenge gate. */
export function isAmazonRobotCheckText(bodyText: string): boolean {
  if (ROBOT_CHECK_GATE_PATTERNS.some((pattern) => pattern.test(bodyText))) {
    return true;
  }
  return (
    ROBOT_CHECK_HUMAN_PATTERNS.some((pattern) => pattern.test(bodyText)) &&
    ROBOT_CHECK_CONTINUE_PATTERNS.some((pattern) => pattern.test(bodyText))
  );
}

/** Pure classifier for a page title that indicates a block. */
export function isAmazonBlockedTitle(title: string): boolean {
  return BLOCKED_TITLE_PATTERNS.some((pattern) => pattern.test(title));
}

/** Pure classifier for a page body's text. Exported for focused unit tests. */
export function isAmazonBlockedText(bodyText: string): boolean {
  return (
    BLOCKED_TEXT_PATTERNS.some((pattern) => pattern.test(bodyText)) ||
    isAmazonRobotCheckText(bodyText)
  );
}

/**
 * Locale-independent DOM markers for an interactive challenge. Covers the
 * classic captcha form *and* Amazon's checkbox gate, whose only stable markers
 * are the captcha form action and the challenge iframe.
 */
export const CHALLENGE_DOM_SELECTOR = [
  'input[name="captchacharacters"]',
  "#captchacharacters",
  'form[action*="validateCaptcha"]',
  'iframe[src*="captcha"]'
].join(", ");

/**
 * CAPTCHA widgets carry stable DOM markers regardless of locale. Fully
 * defensive: a mock page or a page whose DOM shifts mid-navigation must never
 * turn a guard into a failure — on any error we simply fall back to text
 * detection.
 */
async function hasCaptchaDom(page: Page): Promise<boolean> {
  try {
    const count = await page.locator(CHALLENGE_DOM_SELECTOR).count();
    return typeof count === "number" && count > 0;
  } catch {
    return false;
  }
}

/** Every Best Sellers card shape the parser can read. */
export const BESTSELLER_CARD_SELECTOR = [
  '[data-testid="product-card"]',
  ".zg-grid-general-faceout",
  ".p13n-sc-uncoverable-faceout",
  "#gridItemRoot",
  "[data-asin]"
].join(", ");

export type ContentOrChallenge = "content" | "challenge" | "timeout";

/**
 * Wait for `selector` while watching for an interactive challenge.
 *
 * Playwright's `waitForSelector` only ever learns about the selector, so on a
 * block page it sits out the entire navigation timeout. Polling both signals
 * lets a refresh/new challenge variant fail in a few hundred milliseconds
 * instead of minutes. The poll interval is deliberately coarse: a SERP page is
 * large and `count()` forces selector matching, so this is only ever used on
 * the handful of list pages per job, never per product.
 */
export async function waitForContentOrChallenge(
  page: Page,
  selector: string,
  timeout: number,
  pollIntervalMs = 250
): Promise<ContentOrChallenge> {
  const deadline = Date.now() + Math.max(0, timeout);
  for (;;) {
    const [contentCount, challengeCount] = await Promise.all([
      page.locator(selector).count().catch(() => 0),
      page.locator(CHALLENGE_DOM_SELECTOR).count().catch(() => 0)
    ]);
    if (challengeCount > 0) return "challenge";
    if (contentCount > 0) return "content";
    if (Date.now() >= deadline) return "timeout";
    await page.waitForTimeout(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now()))).catch(() => undefined);
  }
}

export async function assertNotBlocked(page: Page, keyword: KeywordMonitor, pageNo: number, date: string): Promise<void> {
  await checkPageBlocked(page, `"${keyword.keyword}" page ${pageNo}`, () => saveCollectorScreenshot(page, keyword, pageNo, date, "blocked"), () => saveCollectorScreenshot(page, keyword, pageNo, date, "amazon-error"), "Search");
}

export async function assertCategoryNotBlocked(page: Page, category: CategoryMonitor, pageNo: number, date: string): Promise<void> {
  await checkPageBlocked(page, `"${category.name}" page ${pageNo}`, () => saveCategoryCollectorScreenshot(page, category, pageNo, date, "blocked"), () => saveCategoryCollectorScreenshot(page, category, pageNo, date, "amazon-error"), "Category");
}

export async function assertReviewPageNotBlocked(page: Page, asin: string, pageNo: number, date: string): Promise<string> {
  // All block detection (including the review-specific "not allowed to see
  // this page" soft block) now lives in the shared classifier so localized
  // blocks raise the canonical "Amazon blocked ... collection" error that the
  // pipeline recognizes for cooldown + circuit-breaking.
  return checkPageBlocked(
    page,
    `ASIN ${asin} reviews page ${pageNo}`,
    () => saveReviewCollectorScreenshot(page, asin, pageNo, date, "blocked"),
    () => saveReviewCollectorScreenshot(page, asin, pageNo, date, "amazon-error"),
    "Review"
  );
}

async function checkPageBlocked(
  page: Page,
  context: string,
  captureBlocked: () => Promise<string>,
  captureError: () => Promise<string>,
  label: string
): Promise<string> {
  const [bodyText, captchaDom, title] = await Promise.all([
    page.locator("body").innerText({ timeout: 5000 }).catch(() => ""),
    hasCaptchaDom(page),
    page.title().catch(() => "")
  ]);
  const blocked = captchaDom || isAmazonBlockedText(bodyText) || isAmazonBlockedTitle(title);

  if (blocked) {
    const screenshot = await captureBlocked();
    throw new Error(`Amazon blocked ${label.toLowerCase()} collection for ${context}. Screenshot: ${screenshot}`);
  }

  const isAmazonError = /Sorry! Something went wrong!/i.test(title) || /something went wrong on our end/i.test(bodyText);
  if (isAmazonError) {
    const screenshot = await captureError();
    throw new Error(`Amazon returned a temporary error page for ${label.toLowerCase()} ${context}. Screenshot: ${screenshot}`);
  }

  const isAmazonMissingPage =
    /couldn.?t find that page/i.test(bodyText) ||
    /try searching or go to amazon.?s home page/i.test(bodyText) ||
    /page not found/i.test(title);
  if (isAmazonMissingPage) {
    const screenshot = await captureError();
    throw new Error(`Amazon returned a missing page for ${label.toLowerCase()} ${context}. Screenshot: ${screenshot}`);
  }
  return bodyText;
}

export async function waitForBestSellerCards(
  page: Page,
  category: CategoryMonitor,
  pageNo: number,
  date: string,
  timeout = timeoutMs()
): Promise<void> {
  const ready = await waitForContentOrChallenge(page, BESTSELLER_CARD_SELECTOR, timeout);
  if (ready === "content") {
    return;
  }
  if (ready === "challenge") {
    // Turns the challenge into the canonical block error, which is deliberately
    // NOT retryable: retrying a gate page only burns the job's time budget.
    await assertCategoryNotBlocked(page, category, pageNo, date);
  }
  const screenshot = await saveCategoryCollectorScreenshot(page, category, pageNo, date, "no-bestseller-cards");
  throw new Error(`page.waitForSelector: Timeout ${timeout}ms exceeded. Screenshot: ${screenshot}`);
}

export async function saveCollectorScreenshot(
  page: Page,
  keyword: KeywordMonitor,
  pageNo: number,
  date: string,
  reason: string
): Promise<string> {
  const safeKeyword = safeFilename(keyword.keyword);
  return await captureScreenshot(page, `${date}-${safeKeyword}-p${pageNo}-${reason}.png`);
}

export async function saveCategoryCollectorScreenshot(
  page: Page,
  category: CategoryMonitor,
  pageNo: number,
  date: string,
  reason: string
): Promise<string> {
  const safeName = safeFilename(category.name);
  return await captureScreenshot(page, `${date}-${safeName || "category"}-bestseller-p${pageNo}-${reason}.png`);
}

export async function saveReviewCollectorScreenshot(
  page: Page,
  asin: string,
  pageNo: number,
  date: string,
  reason: string
): Promise<string> {
  return await captureScreenshot(page, `${date}-${safeFilename(asin)}-reviews-p${pageNo}-${reason}.png`);
}

function safeFilename(name: string): string {
  return name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 48);
}

async function captureScreenshot(page: Page, filename: string): Promise<string> {
  const directory = join(process.cwd(), "data", "collector-screenshots");
  if (!existsSync(directory)) {
    mkdirSync(directory, { recursive: true });
  }
  const filePath = join(directory, filename);
  await page.screenshot({ path: filePath, fullPage: true }).catch(() => undefined);
  return filePath;
}
