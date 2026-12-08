import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page, Response } from "playwright";
import type { CategoryMonitor, KeywordMonitor } from "@amazon-monitor/shared";
import { timeoutMs } from "./config.js";

/** Error thrown when Amazon responds with HTTP 429/503 throttling. */
export class AmazonThrottleError extends Error {
  readonly httpStatus: number;
  readonly retryAfterMs?: number;

  constructor(message: string, httpStatus: number, retryAfterMs?: number) {
    super(message);
    this.name = "AmazonThrottleError";
    this.httpStatus = httpStatus;
    if (retryAfterMs !== undefined) {
      this.retryAfterMs = retryAfterMs;
    }
  }
}

/** Error thrown when Amazon redirects collection to an authentication sign-in wall. */
export class AmazonSignInWallError extends Error {
  readonly url?: string;

  constructor(message: string, url?: string) {
    super(message);
    this.name = "AmazonSignInWallError";
    if (url !== undefined) {
      this.url = url;
    }
  }
}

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
  /are you a human/i
];

/** Localized temporary error phrases across Amazon marketplaces (500/503 dog pages). */
const TEMPORARY_ERROR_PATTERNS: readonly RegExp[] = [
  // English
  /sorry[,!]?\s*something went wrong!?/i,
  /something went wrong on our end/i,
  /an error occurred when we tried to process your request/i,
  // German
  /tut uns leid[,!]?\s*(?:es ist ein fehler aufgetreten|etwas ist schiefgelaufen)/i,
  /auf unserer seite ist (?:etwas schief ?gelaufen|ein fehler aufgetreten)/i,
  /es ist ein fehler aufgetreten/i,
  // French
  /désolé\s*[,!]?\s*un problème est survenu/i,
  /un problème est survenu (?:de notre côté|lors du traitement)/i,
  /une erreur s['’]est produite/i,
  // Spanish
  /¡?lo sentimos[,!]?\s*(?:algo salió mal|ha ocurrido un error)/i,
  /algo salió mal (?:de|por) nuestro lado/i,
  /se produjo un error/i,
  // Italian
  /siamo spiacenti[,!]?\s*(?:si è verificato un errore|qualcosa è andato storto)/i,
  /si è verificato un errore/i,
  /qualcosa è andato storto/i,
  // Japanese
  /ご迷惑をおかけしています/i,
  /当サイト側で問題が発生しました/i,
  /申し訳(?:ありません|ございません)[。、!]?\s*(?:エラー|問題)が発生/i,
  /リクエストの処理中にエラーが発生しました/i
];

/** Localized missing-page (404) phrases across Amazon marketplaces. */
const MISSING_PAGE_PATTERNS: readonly RegExp[] = [
  // English
  /couldn.?t find that page/i,
  /try searching or go to amazon.?s home page/i,
  /page not found/i,
  // German
  /wir konnten diese seite leider nicht finden/i,
  /diese seite (?:konnte|wurde) nicht gefunden/i,
  /seite nicht gefunden/i,
  /versuchen sie es über die suche oder gehen sie zur amazon-startseite/i,
  // French
  /nous n['’]avons pas pu trouver cette page/i,
  /cette page est introuvable/i,
  /page introuvable/i,
  /page non trouvée/i,
  /essayez de faire une recherche ou allez sur la page d['’]accueil d['’]amazon/i,
  // Spanish
  /no (?:pudimos|hemos podido) encontrar esa página/i,
  /página no encontrada/i,
  /intenta buscar o ve a la página de inicio de amazon/i,
  // Italian
  /non siamo riusciti a trovare questa pagina/i,
  /impossibile trovare questa pagina/i,
  /pagina non trovata/i,
  /prova a effettuare una ricerca o vai alla home page di amazon/i,
  // Japanese
  /お探しのページが見つかりません/i,
  /ページが見つかりません/i,
  /検索をお試しいただくか、?amazonのホームページへお進みください/i
];

export const SIGN_IN_WALL_SELECTOR = 'form[name="signIn"], #ap_email';

const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

/** Pure classifier for a sign-in redirect URL (`/ap/signin`). */
export function isAmazonSignInUrl(url: string): boolean {
  return /\/ap\/signin(?:[/?#]|$)/i.test(url);
}

/** Pure classifier for localized Amazon temporary error pages. */
export function isAmazonTemporaryErrorText(text: string): boolean {
  return TEMPORARY_ERROR_PATTERNS.some((pattern) => pattern.test(text));
}

/** Pure classifier for localized Amazon missing-page (404) responses. */
export function isAmazonMissingPageText(text: string): boolean {
  return MISSING_PAGE_PATTERNS.some((pattern) => pattern.test(text));
}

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
 * The interactive gate Amazon actually serves now (page type MitigationService):
 *
 *   Check the box to continue.
 *   [ ] I am human
 *   ( Continue shopping )
 *
 * Ticking `#continueCheck` is what enables the submit button, which POSTs to
 * /checkpoint/validate and sets the clearance cookie. No image, no third-party
 * widget — so unlike the character CAPTCHA it can be passed deterministically.
 * Selectors verified against the live page (amazon.com/checkpoint/continue).
 */
const ROBOT_CHECK_GATE_CHECKBOX = "#continueCheck";
const ROBOT_CHECK_GATE_SUBMIT = "#continueButton button";

/**
 * Tick the gate's checkbox and submit it.
 *
 * Returns true ONLY when the gate is gone afterwards: a rejected token renders
 * the gate again, and that must still read as a block rather than as "passed".
 * The submit redirects to the storefront home, so callers have to re-open the
 * page they wanted — the clearance cookie makes that navigation succeed.
 */
export async function passRobotCheckGate(page: Page, timeout = 15000): Promise<boolean> {
  const checkbox = page.locator(ROBOT_CHECK_GATE_CHECKBOX);
  if ((await checkbox.count().catch(() => 0)) === 0) {
    return false;
  }
  try {
    await checkbox.check({ timeout: 5000 });
    await page.locator(ROBOT_CHECK_GATE_SUBMIT).click({ timeout: 5000 });
  } catch {
    return false;
  }
  const deadline = Date.now() + Math.max(0, timeout);
  for (;;) {
    if ((await page.locator(ROBOT_CHECK_GATE_CHECKBOX).count().catch(() => 0)) === 0) {
      return true;
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await page.waitForTimeout(250).catch(() => undefined);
  }
}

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

async function hasSignInWallDom(page: Page): Promise<boolean> {
  try {
    const count = await page.locator(SIGN_IN_WALL_SELECTOR).count();
    return typeof count === "number" && count > 0;
  } catch {
    return false;
  }
}

export function parseRetryAfterMs(headerValue: string | null | undefined, now = Date.now()): number | undefined {
  const trimmed = headerValue?.trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return undefined;
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1000));
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, parsed - now));
}

async function readRetryAfterHeader(response: Response): Promise<string | null> {
  try {
    if (typeof response.headerValue === "function") {
      const value = await response.headerValue("retry-after");
      if (value != null) return value;
    }
  } catch {
    // Fall back to synchronous headers map.
  }
  try {
    if (typeof response.headers === "function") {
      const headers = response.headers();
      for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === "retry-after") return value;
      }
    }
  } catch {
    // Ignore malformed response mocks.
  }
  return null;
}

/**
 * Inspect the main-frame navigation HTTP status immediately after `page.goto()`
 * so HTTP 429/503 throttling and HTTP 403 WAF blocks fail fast instead of burning
 * selector-wait timeouts.
 */
export async function assertResponseNotThrottled(
  response: Response | null,
  context: string,
  label: string,
  captureScreenshot?: () => Promise<string>
): Promise<void> {
  if (!response || typeof response.status !== "function") {
    return;
  }
  const status = response.status();
  if (status === 429 || status === 503) {
    const retryAfterMs = parseRetryAfterMs(await readRetryAfterHeader(response));
    const screenshot = captureScreenshot ? await captureScreenshot().catch(() => "") : "";
    const retryHint = retryAfterMs !== undefined ? ` (retry-after ${retryAfterMs}ms)` : "";
    const screenshotHint = screenshot ? ` Screenshot: ${screenshot}` : "";
    throw new AmazonThrottleError(
      `Amazon throttled ${label.toLowerCase()} collection for ${context} (HTTP ${status})${retryHint}.${screenshotHint}`,
      status,
      retryAfterMs
    );
  }
  if (status === 403) {
    const screenshot = captureScreenshot ? await captureScreenshot().catch(() => "") : "";
    const screenshotHint = screenshot ? ` Screenshot: ${screenshot}` : "";
    throw new Error(`Amazon blocked ${label.toLowerCase()} collection for ${context} (HTTP 403).${screenshotHint}`);
  }
}

export async function assertNotBlocked(
  page: Page,
  keyword: KeywordMonitor,
  pageNo: number,
  date: string,
  response?: Response | null
): Promise<void> {
  await checkPageBlocked(
    page,
    `"${keyword.keyword}" page ${pageNo}`,
    () => saveCollectorScreenshot(page, keyword, pageNo, date, "blocked"),
    () => saveCollectorScreenshot(page, keyword, pageNo, date, "amazon-error"),
    "Search",
    response
  );
}

export async function assertCategoryNotBlocked(
  page: Page,
  category: CategoryMonitor,
  pageNo: number,
  date: string,
  response?: Response | null
): Promise<void> {
  await checkPageBlocked(
    page,
    `"${category.name}" page ${pageNo}`,
    () => saveCategoryCollectorScreenshot(page, category, pageNo, date, "blocked"),
    () => saveCategoryCollectorScreenshot(page, category, pageNo, date, "amazon-error"),
    "Category",
    response
  );
}

export async function assertReviewPageNotBlocked(
  page: Page,
  asin: string,
  pageNo: number,
  date: string,
  response?: Response | null
): Promise<string> {
  // All block detection (including the review-specific "not allowed to see
  // this page" soft block) now lives in the shared classifier so localized
  // blocks raise the canonical "Amazon blocked ... collection" error that the
  // pipeline recognizes for cooldown + circuit-breaking.
  return checkPageBlocked(
    page,
    `ASIN ${asin} reviews page ${pageNo}`,
    () => saveReviewCollectorScreenshot(page, asin, pageNo, date, "blocked"),
    () => saveReviewCollectorScreenshot(page, asin, pageNo, date, "amazon-error"),
    "Review",
    response
  );
}

export async function assertDetailPageNotBlocked(
  page: Page,
  context: string,
  response?: Response | null
): Promise<void> {
  await checkPageBlocked(
    page,
    context,
    () => captureScreenshot(page, `detail-${safeFilename(context)}-blocked.png`),
    () => captureScreenshot(page, `detail-${safeFilename(context)}-amazon-error.png`),
    "Detail",
    response
  );
}

function safePageUrl(page: Page): string {
  try {
    return typeof page.url === "function" ? page.url() : "";
  } catch {
    return "";
  }
}

async function checkPageBlocked(
  page: Page,
  context: string,
  captureBlocked: () => Promise<string>,
  captureError: () => Promise<string>,
  label: string,
  response?: Response | null
): Promise<string> {
  if (response) {
    await assertResponseNotThrottled(response, context, label, captureBlocked);
  }
  const currentUrl = safePageUrl(page);
  const [bodyText, captchaDom, signInDom, title] = await Promise.all([
    page.locator("body").innerText({ timeout: 5000 }).catch(() => ""),
    hasCaptchaDom(page),
    hasSignInWallDom(page),
    page.title().catch(() => "")
  ]);
  const blocked = captchaDom || isAmazonBlockedText(bodyText) || isAmazonBlockedTitle(title);

  if (blocked) {
    // The interactive gate is a plain form, so pass it instead of failing the job.
    // The submit lands on the storefront home, so the requested page must be
    // re-opened: throw a RETRYABLE error and let the collector's existing retry
    // loop do that with the clearance cookie already set.
    if (await passRobotCheckGate(page)) {
      throw new Error(
        `Amazon robot-check gate passed for ${label.toLowerCase()} ${context}. Re-opening the page with the clearance cookie.`
      );
    }
    const screenshot = await captureBlocked();
    throw new Error(`Amazon blocked ${label.toLowerCase()} collection for ${context}. Screenshot: ${screenshot}`);
  }

  if (isAmazonSignInUrl(currentUrl) || signInDom) {
    const screenshot = await captureError();
    throw new AmazonSignInWallError(
      `Amazon redirected ${label.toLowerCase()} collection for ${context} to sign-in wall. Screenshot: ${screenshot}`,
      currentUrl || undefined
    );
  }

  const isAmazonError = isAmazonTemporaryErrorText(title) || isAmazonTemporaryErrorText(bodyText);
  if (isAmazonError) {
    const screenshot = await captureError();
    throw new Error(`Amazon returned a temporary error page for ${label.toLowerCase()} ${context}. Screenshot: ${screenshot}`);
  }

  const isAmazonMissingPage = isAmazonMissingPageText(title) || isAmazonMissingPageText(bodyText);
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
  if (ready === "challenge" || ready === "timeout") {
    // Turns a challenge, sign-in wall, or temporary error page into its canonical
    // error instead of letting a generic selector timeout mask it.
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
  if (typeof page.screenshot === "function") {
    await page.screenshot({ path: filePath, fullPage: true }).catch(() => undefined);
  }
  return filePath;
}
