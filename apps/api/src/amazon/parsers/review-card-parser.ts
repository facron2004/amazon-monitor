import type { CollectedReview } from "@amazon-monitor/shared";

export const REVIEW_CARD_SELECTOR = '[data-hook="review"]';

/**
 * Raw field strings as read from one Amazon review card. All parsing into
 * structured values happens node-side in mapRawReviewCard so it stays
 * unit-testable — page.evaluate can only run self-contained functions.
 */
export interface RawReviewCard {
  externalId: string;
  ratingText: string;
  title: string;
  body: string;
  dateText: string;
  reviewerName: string;
  variantText: string;
  verifiedText: string;
  helpfulText: string;
}

/**
 * Extract review cards from an Amazon product-reviews page. Runs inside
 * page.evaluate — must stay self-contained (no imports, no closures).
 */
export function extractRawReviewCards(): RawReviewCard[] {
  const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-hook="review"]'));
  return cards.map((card) => {
    const ratingEl = card.querySelector<HTMLElement>('[data-hook*="review-star-rating"] .a-icon-alt');
    const ratingText =
      ratingEl?.getAttribute("title")?.trim()
      || ratingEl?.textContent?.trim()
      || card.querySelector<HTMLElement>('i.a-icon-star .a-icon-alt, i.a-icon-star-small .a-icon-alt')?.textContent?.trim()
      || "";
    const title = (card.querySelector<HTMLElement>('[data-hook="review-title"]')?.innerText ?? "").trim();
    const body = (card.querySelector<HTMLElement>('[data-hook="review-body"]')?.innerText ?? "").trim();
    const dateText = (card.querySelector<HTMLElement>('[data-hook="review-date"]')?.innerText ?? "").trim();
    const reviewerName = (card.querySelector<HTMLElement>(".a-profile-name")?.innerText ?? "").trim();
    const variantText = (card.querySelector<HTMLElement>('[data-hook="format-strip"]')?.innerText ?? "").trim();
    const verifiedText = Array.from(
      card.querySelectorAll<HTMLElement>('[data-hook="avp-badge"], [data-hook="avp-badge-linkless"], [data-hook="cr-validation-info"]')
    )
      .map((el) => (el.innerText || el.textContent || "").trim())
      .find(Boolean) ?? "";
    const helpfulText = (card.querySelector<HTMLElement>('[data-hook="helpful-vote-statement"]')?.innerText ?? "").trim();
    return {
      externalId: (card.id || "").trim(),
      ratingText,
      title,
      body,
      dateText,
      reviewerName,
      variantText,
      verifiedText,
      helpfulText
    };
  });
}

/** Map one raw card into a structured review; null when it is not storable. */
export function mapRawReviewCard(raw: RawReviewCard): CollectedReview | null {
  const rating = parseReviewRating(raw.ratingText);
  const title = cleanReviewTitle(raw.title);
  if (rating === null || !title || !raw.body) return null;
  return {
    externalReviewId: raw.externalId || null,
    rating,
    title,
    body: raw.body,
    reviewDate: parseReviewDateText(raw.dateText),
    reviewerName: raw.reviewerName || null,
    variant: parseReviewVariant(raw.variantText),
    verifiedPurchase: parseVerifiedPurchase(raw.verifiedText),
    helpfulVotes: parseHelpfulVotes(raw.helpfulText)
  };
}

/**
 * Star-rating text across marketplaces:
 * "4.5 out of 5 stars", "4,5 von 5 Sternen", "4,5 sur 5 étoiles",
 * "5つ星のうち4.5", "4.5 de 5 estrellas"…
 */
export function parseReviewRating(value: string): number | null {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return null;
  // Anchored patterns: the rating element always starts with the number, and
  // anchoring stops the star fallback from matching the "5" in "out of 5 stars".
  const numberPattern = "[0-5](?:[.,][0-9]+)?";
  const match =
    text.match(new RegExp("^5\\s*(?:つ星|星)\\s*のうち\\s*(" + numberPattern + ")", "i"))
    ?? text.match(new RegExp("^(" + numberPattern + ")\\s*(?:out of|von|sur|de|su|d['’])\\s*5", "i"))
    ?? text.match(new RegExp("^(" + numberPattern + ")\\s*(?:stars?|sterne[n]?|étoiles?|estrellas?|estrelas?|stelle|sterren|つ星|星|颗星)", "i"))
    ?? text.match(new RegExp("^(" + numberPattern + ")$"));
  const raw = match?.[1]?.replace(",", ".");
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 5 ? parsed : null;
}

/**
 * Review date text across marketplaces:
 * "Reviewed in the United States on March 14, 2026",
 * "Bewertet in Deutschland am 14. März 2026",
 * "Commenté en France le 14 mars 2026",
 * "2026年3月14日に日本でレビューされました".
 * Returns YYYY-MM-DD or null when the text cannot be parsed.
 */
export function parseReviewDateText(value: string): string | null {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return null;

  const cjk = text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (cjk) return formatIsoDate(Number(cjk[1]), Number(cjk[2]), Number(cjk[3]));

  const monthNames = monthNameToNumber();
  // "14 March 2026" / "14. März 2026" / "14 de marzo de 2026" / "14 mars 2026"
  const dayFirst = text.match(/(\d{1,2})(?:\s*\.|\s*(?:th|st|nd|rd|er|º|°))?\s+(?:de\s+|d['’]\s+|del\s+|am\s+|le\s+|il\s+|el\s+)?([A-Za-zÀ-ÿ]+)\s*(?:de\s+|del\s+|d['’]\s+)?,?\s*(\d{4})/);
  if (dayFirst) {
    const month = monthNames[dayFirst[2].toLowerCase()];
    if (month) return formatIsoDate(Number(dayFirst[3]), month, Number(dayFirst[1]));
  }
  // "March 14, 2026" / "März 14 2026"
  const monthFirst = text.match(/([A-Za-zÀ-ÿ]+)\s+(\d{1,2})(?:\s*(?:th|st|nd|rd))?\s*,?\s*(\d{4})/);
  if (monthFirst) {
    const month = monthNames[monthFirst[1].toLowerCase()];
    if (month) return formatIsoDate(Number(monthFirst[3]), month, Number(monthFirst[2]));
  }
  return null;
}

/** "Color: Black" / "Farbe: Schwarz" / "色: ブラック" → the value part. */
export function parseReviewVariant(value: string): string | null {
  const firstLine = value.split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return null;
  const colon = firstLine.indexOf(":");
  const wideColon = firstLine.indexOf("：");
  const splitAt = colon >= 0 ? colon : wideColon;
  if (splitAt < 0) return null;
  const variant = firstLine.slice(splitAt + 1).trim();
  return variant || null;
}

/** "One person found this helpful" / "12 Personen fanden dies hilfreich" / "12人が…". */
export function parseHelpfulVotes(value: string): number | null {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return null;
  if (/^(?:a\s+)?(?:one|eine[rn]?|uno|une|una|1人)\b/i.test(text)) return 1;
  const match = text.match(/(\d{1,3}(?:[.,， \t\u00A0\u202F]\d{3})+|\d+)/);
  if (!match) return null;
  const parsed = Number(match[1].replace(/[.,， \t\u00A0\u202F]/g, ""));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function parseVerifiedPurchase(value: string): boolean {
  return /verified purchase|verifizierter kauf|購入済み|achat vérifié|compra verificada|acquisto verificato|compra verificada/i.test(value);
}

/**
 * The review-title block sometimes bundles the star line and the date line
 * with the actual title. Drop those lines and keep the first remaining one.
 */
export function cleanReviewTitle(value: string): string {
  const noisePatterns = [
    /^\d[.,]\d?\s*(out of|von|sur|de|su|のうち|つ星|星)/i,
    /^\d+\s*(out of|von|sur|de|su)\s*5/i,
    /^(reviewed|bewertet|commenté|opinión|opinion|recensito|reseñado|レビュー)\b/i,
    /^\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/
  ];
  const lines = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((line) => !noisePatterns.some((pattern) => pattern.test(line)));
  return lines[0] ?? "";
}

function formatIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1990 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? null : iso;
}

const monthNamesByNumber: string[][] = [
  ["january", "januar", "janvier", "enero", "gennaio", "janeiro"],
  ["february", "februar", "février", "fevrier", "febrero", "febbraio", "fevereiro"],
  ["march", "märz", "marz", "maerz", "mars", "marzo", "março"],
  ["april", "avril", "abril", "aprile"],
  ["may", "mai", "mayo", "maggio", "maio"],
  ["june", "juni", "juin", "junio", "giugno", "junho"],
  ["july", "juli", "juillet", "julio", "luglio", "julho"],
  ["august", "augustus", "agosto", "août", "aout"],
  ["september", "septiembre", "setiembre", "septembre", "settembre", "setembro"],
  ["october", "oktober", "octobre", "octubre", "ottobre", "outubro"],
  ["november", "novembre", "noviembre", "novembro"],
  ["december", "dezember", "décembre", "decembre", "diciembre", "dicembre", "dezembro"]
];

function monthNameToNumber(): Record<string, number> {
  const map: Record<string, number> = {};
  monthNamesByNumber.forEach((names, index) => {
    for (const name of names) {
      map[name] = index + 1;
    }
  });
  return map;
}
