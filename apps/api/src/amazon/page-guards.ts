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

/** Pure classifier for a page body's text. Exported for focused unit tests. */
export function isAmazonBlockedText(bodyText: string): boolean {
  return BLOCKED_TEXT_PATTERNS.some((pattern) => pattern.test(bodyText));
}

/**
 * CAPTCHA widgets carry stable DOM markers regardless of locale. Fully
 * defensive: a mock page or a page whose DOM shifts mid-navigation must never
 * turn a guard into a failure — on any error we simply fall back to text
 * detection.
 */
async function hasCaptchaDom(page: Page): Promise<boolean> {
  try {
    const count = await page
      .locator('input[name="captchacharacters"], #captchacharacters, iframe[src*="captcha"]')
      .count();
    return typeof count === "number" && count > 0;
  } catch {
    return false;
  }
}

export async function assertNotBlocked(page: Page, keyword: KeywordMonitor, pageNo: number, date: string): Promise<void> {
  await checkPageBlocked(page, `"${keyword.keyword}" page ${pageNo}`, () => saveCollectorScreenshot(page, keyword, pageNo, date, "blocked"), () => saveCollectorScreenshot(page, keyword, pageNo, date, "amazon-error"), "Search");
}

export async function assertCategoryNotBlocked(page: Page, category: CategoryMonitor, pageNo: number, date: string): Promise<void> {
  await checkPageBlocked(page, `"${category.name}" page ${pageNo}`, () => saveCategoryCollectorScreenshot(page, category, pageNo, date, "blocked"), () => saveCategoryCollectorScreenshot(page, category, pageNo, date, "amazon-error"), "Category");
}

export async function assertReviewPageNotBlocked(page: Page, asin: string, pageNo: number, date: string): Promise<void> {
  // All block detection (including the review-specific "not allowed to see
  // this page" soft block) now lives in the shared classifier so localized
  // blocks raise the canonical "Amazon blocked ... collection" error that the
  // pipeline recognizes for cooldown + circuit-breaking.
  await checkPageBlocked(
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
): Promise<void> {
  const [bodyText, captchaDom] = await Promise.all([
    page.locator("body").innerText({ timeout: 5000 }).catch(() => ""),
    hasCaptchaDom(page)
  ]);
  const blocked = captchaDom || isAmazonBlockedText(bodyText);

  if (blocked) {
    const screenshot = await captureBlocked();
    throw new Error(`Amazon blocked ${label.toLowerCase()} collection for ${context}. Screenshot: ${screenshot}`);
  }

  const title = await page.title().catch(() => "");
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
}

export async function waitForBestSellerCards(page: Page, category: CategoryMonitor, pageNo: number, date: string): Promise<void> {
  await page
    .waitForSelector('[data-testid="product-card"], .zg-grid-general-faceout, .p13n-sc-uncoverable-faceout, #gridItemRoot, [data-asin]', {
      timeout: timeoutMs()
    })
    .catch(async (error) => {
      const screenshot = await saveCategoryCollectorScreenshot(page, category, pageNo, date, "no-bestseller-cards");
      throw new Error(`${error instanceof Error ? error.message : String(error)} Screenshot: ${screenshot}`);
    });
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
