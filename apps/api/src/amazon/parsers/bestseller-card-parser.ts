import type { BestSellerProductInput } from "@amazon-monitor/shared";
import {
  couponPatterns,
  dealPatterns,
  parsePrice,
  inferCurrency,
  parseRating,
  parseInteger,
  cleanPromoText,
  promoMatch,
  extractAsin,
  absolutize,
  uniqueElements,
  normalizeSpace,
  reviewCandidate,
  findReviewText
} from "./parser-utils.js";

export {
  couponPatterns,
  dealPatterns,
  parsePrice,
  inferCurrency,
  parseRating,
  parseInteger,
  cleanPromoText,
  promoMatch,
  extractAsin,
  absolutize,
  uniqueElements,
  normalizeSpace,
  reviewCandidate,
  findReviewText
};

interface BestSellerCardInput {
  categoryName: string;
  categoryUrl: string;
}

export interface BestSellerCardCounts {
  inRange: number;
  unseen: number;
}

interface BestSellerCardProbe {
  topN: number;
  seenAsins: string[];
  expectedOnPage: number;
  previousCounts?: BestSellerCardCounts;
  stopOnStable: boolean;
  finalPass: boolean;
}

export function extractBestSellerCards(input: BestSellerCardInput & { probe: BestSellerCardProbe }): BestSellerCardCounts | BestSellerProductInput[];
export function extractBestSellerCards(input: BestSellerCardInput): BestSellerProductInput[];
export function extractBestSellerCards(input: BestSellerCardInput & { probe?: BestSellerCardProbe }): BestSellerCardCounts | BestSellerProductInput[] {
  // Inlined from parser-utils.ts for page.evaluate serialization
  // ── DOM helpers inlined here so Playwright's page.evaluate() serialization includes them ──
  const h = {
    textOf(root: ParentNode, selectors: string[]): string {
      for (const selector of selectors) {
        const value = root.querySelector<HTMLElement>(selector)?.innerText?.trim();
        if (value) return value;
      }
      return "";
    },
    priceTextOf(root: ParentNode, selectors: string[]): string {
      for (const selector of selectors) {
        const price = root.querySelector(selector);
        if (!price) continue;

        const whole = price.querySelector(".a-price-whole")?.textContent?.trim();
        const fraction = price.querySelector(".a-price-fraction")?.textContent?.trim();
        if (whole && fraction && /^\d{1,2}$/.test(fraction)) {
          // Amazon can hide the separator when cents are displayed as superscript.
          const wholeAmount = whole.replace(/[.,]$/, "");
          const separator = whole.match(/[.,]$/)?.[0] ?? (wholeAmount.includes(".") ? "," : ".");
          const symbol = price.querySelector(".a-price-symbol")?.textContent?.trim() ?? "";
          return `${symbol}${wholeAmount}${separator}${fraction}`;
        }

        const value = price.querySelector(".a-offscreen")?.textContent?.trim() || price.textContent?.trim();
        if (value && h.parsePrice(value) !== null) return value;
      }
      return "";
    },
    firstHref(root: ParentNode, selectors: string[]): string {
      for (const selector of selectors) {
        const value = root.querySelector<HTMLAnchorElement>(selector)?.getAttribute("href")?.trim();
        if (value) return value;
      }
      return "";
    },
    findCouponText(root: HTMLElement): string | null {
      return h.findPromoText(root, h.couponPatterns(), [
        '[id*="coupon" i]',
        '[class*="coupon" i]',
        '[aria-label*="coupon" i]',
        '[title*="coupon" i]',
        ".s-coupon-unclipped",
        ".s-coupon-clipped",
        ".s-coupon-highlight-color",
        ".couponBadge",
        '[data-a-badge-type="coupon"]',
        '[data-testid*="coupon" i]',
        '[data-cy*="coupon" i]'
      ]);
    },
    findDealBadge(root: HTMLElement): string | null {
      return h.findPromoText(root, h.dealPatterns(), [
        '[id*="deal" i]',
        '[class*="deal" i]',
        '[aria-label*="deal" i]',
        '[title*="deal" i]',
        ".a-badge-text",
        ".a-badge-label",
        ".a-badge-label-inner",
        ".s-label-popover-default",
        ".puis-label-popover-default",
        '[data-a-badge-type="deal"]',
        '[data-testid*="deal" i]',
        '[data-cy*="deal" i]',
        ".dealBadge"
      ]);
    },
    findPromoText(root: HTMLElement, patterns: RegExp[], selectors: string[]): string | null {
      let previous = "";
      for (const element of root.querySelectorAll<HTMLElement>(selectors.join(", "))) {
        for (const raw of [
          element.getAttribute("aria-label") ?? "",
          element.getAttribute("title") ?? "",
          element.innerText ?? "",
          element.textContent ?? ""
        ]) {
          const candidate = raw.trim();
          if (!candidate) continue;
          // Adjacent fragments can form a coupon and take priority over the next fragment alone.
          const combined = previous ? h.promoMatch(`${previous}\n${candidate}`, patterns) : null;
          const value = combined ?? h.promoMatch(candidate, patterns);
          if (value) return value;
          previous = candidate;
        }
      }
      return null;
    },
    promoMatch(value: string, patterns: RegExp[]): string | null {
      const raw = value.trim();
      if (!raw) return null;
      const compact = raw.replace(/\s+/g, " ").trim();
      const lines = raw.split(/\r?\n/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
      const candidates = compact.length <= 180 ? [compact] : [];
      for (let index = 0; index < lines.length; index += 1) {
        candidates.push(lines[index]);
        if (lines[index + 1]) {
          candidates.push(`${lines[index]} ${lines[index + 1]}`);
        }
      }
      for (const text of Array.from(new Set(candidates))) {
        if (!text || text.length > 180) continue;
        for (const pattern of patterns) {
          const match = text.match(pattern);
          const candidate = h.cleanPromoText(match?.[0] ?? (pattern.test(text) ? text : ""));
          if (candidate) return candidate;
        }
      }
      return null;
    },
    couponPatterns(): RegExp[] {
      return [
        // Standard coupon patterns
        /\bSave\s+(?:an?\s+)?(?:[$€£¥]\s*[\d,.]+|HKD\s*[\d,.]+|CAD\s*[\d,.]+|AUD\s*[\d,.]+|[\d.]+%)\s+with\s+coupon\b/i,
        /\b(?:Apply|Clip|Redeem|Use)\s+(?:an?\s+)?(?:[$€£¥]\s*[\d,.]+|HKD\s*[\d,.]+|CAD\s*[\d,.]+|AUD\s*[\d,.]+|[\d.]+%)?\s*coupon\b/i,
        /\b(?:[$€£¥]\s*[\d,.]+|HKD\s*[\d,.]+|CAD\s*[\d,.]+|AUD\s*[\d,.]+|[\d.]+%)\s+(?:off\s+)?(?:with\s+)?coupon\b/i,
        // Extra coupon savings
        /\bExtra\s+(?:[$€£¥]\s*[\d,.]+|[\d.]+%)\s+off\s+(?:with\s+)?coupon\b/i,
        /\bSave\s+(?:[$€£¥]\s*[\d,.]+|[\d.]+%)\s+coupon\b/i,
        /\bclip\s+coupon\b/i,
        // Coupon applied automatically
        /\bcoupon\s+applied\s+(?:automatically\s+)?at\s+checkout\b/i,
        /\b(?:[$€£¥]\s*[\d,.]+|[\d.]+%)\s+coupon\s+applied\b/i,
        /\b(?:with|use|redeem)\s+(?:this\s+)?coupon\b/i
      ];
    },
    dealPatterns(): RegExp[] {
      return [
        /\b(?:limited\s+time\s+deal|prime[\s-]*exclusive\s+(?:deal|savings)|prime[\s-]*day'?s?[\s-]*(?:deals?|exclusive|savings|sale)|prime[\s-]*big[\s-]*deal[\s-]*days?|prime[\s-]*early[\s-]*access[\s-]*deal|prime[\s-]*member[\s-]*exclusive[\s-]*deal|deal\s+of\s+the\s+day|lightning\s+deal|black\s+friday\s+deal|cyber\s+monday\s+deal)\b/i,
        /^deal$/i
      ];
    },
    cleanPromoText(value: string): string | null {
      const text = value.replace(/\s+/g, " ").replace(/\bDetails\b.*$/i, "").trim();
      return text && text.length <= 90 ? text : null;
    },
    findRankLine(root: HTMLElement): string {
      return root.innerText.split("\n").map((l) => l.trim()).find((line) => /^#\s*\d+/.test(line)) ?? "";
    },
    extractAsin(value: string): string {
      const match = value.match(/(?:dp|gp\/product)\/([A-Z0-9]{10})/i) ?? value.match(/\b([A-Z0-9]{10})\b/i);
      return match?.[1]?.toUpperCase() ?? "";
    },
    absolutize(href: string): string {
      try { return new URL(href, window.location.origin).toString(); } catch { return href; }
    },
    parsePrice(value: string): number | null {
      let cleaned = value.replace(/[$\u20AC\u00A3\u00A5]/g, "").replace(/[\s\u00A0]/g, "");
      const lastDot = cleaned.lastIndexOf(".");
      const lastComma = cleaned.lastIndexOf(",");
      if (lastDot !== -1 && lastComma !== -1) {
        if (lastComma > lastDot) {
          cleaned = cleaned.replace(/\./g, "").replace(",", ".");
        } else {
          cleaned = cleaned.replace(/,/g, "");
        }
      } else if (lastComma !== -1 && lastDot === -1) {
        if (/,\d{1,2}$/.test(cleaned)) {
          cleaned = cleaned.replace(",", ".");
        } else {
          cleaned = cleaned.replace(/,/g, "");
        }
      }
      const match = cleaned.match(/([0-9]+(?:\.[0-9]{1,2})?)/);
      return match ? Number(match[1]) : null;
    },
    inferCurrency(value: string): string {
      const trimmed = value.trim().replace(/\s+/g, "");
      if (/HKD/i.test(trimmed)) return "HKD";
      if (/USD/i.test(trimmed)) return "USD";
      const prefixed = /(?:^|[^A-Za-z])(CDN|CA|AU|US|C|A|S|HK|MX|R|NZ)\$/i.exec(trimmed);
      if (prefixed) {
        const code = prefixed[1].toUpperCase();
        if (code === "CDN" || code === "CA" || code === "C") return "CAD";
        if (code === "AU" || code === "A") return "AUD";
        if (code === "US") return "USD";
        if (code === "S") return "SGD";
        if (code === "HK") return "HKD";
        if (code === "MX") return "MXN";
        if (code === "R") return "BRL";
        if (code === "NZ") return "NZD";
      }
      const match = trimmed.match(/[$£€¥]/);
      return match?.[0] ?? "$";
    },
    parseRating(value: string): number | null {
      const normalized = value.replace(/\s+/g, " ").trim();
      if (!normalized) return null;
      const numberPattern = "[0-5](?:[.,][0-9]+)?";
      const match =
        normalized.match(new RegExp(`5\\s*(?:つ星|星)\\s*のうち\\s*(${numberPattern})`, "i"))
        ?? normalized.match(new RegExp(`(${numberPattern})\\s*(?:out of|von|sur|de|su)\\s*5`, "i"))
        ?? normalized.match(new RegExp(`(${numberPattern})\\s*(?:stars?|sterne[n]?|étoiles?|estrellas?|estrelas?|stelle|sterren|つ星|星|颗星)`, "i"))
        ?? normalized.match(new RegExp(`^(${numberPattern})$`));
      const raw = match?.[1]?.replace(",", ".");
      if (!raw) return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed >= 0 && parsed <= 5 ? parsed : null;
    },
    parseInteger(value: string): number | null {
      const match = value.replace(/,/g, "").match(/([0-9]+)/);
      return match ? Number(match[1]) : null;
    },
    findReviewText(root: HTMLElement): string {
      const reviewElements = root.querySelectorAll<HTMLElement>(
        'a[href*="customerReviews"], a[href*="product-reviews"], a[href*="#customerReviews"], a[href*="cm_cr"], [aria-label*="rating" i], [aria-label*="review" i], [title*="rating" i], [title*="review" i]'
      );

      for (const element of reviewElements) {
        const candidates = [
          element.getAttribute("aria-label") ?? "",
          element.getAttribute("title") ?? "",
          element.innerText ?? "",
          element.textContent ?? ""
        ];
        if (!/\b(?:ratings?|reviews?)\b/i.test(candidates.join(" "))) continue;
        for (const candidate of candidates) {
          const value = h.reviewCandidate(candidate);
          if (value) return value;
        }
      }

      const lines = root.innerText.split("\n").map((line) => line.trim()).filter(Boolean);
      for (const line of lines) {
        const value = h.reviewCandidate(line);
        if (value && /\b(?:ratings?|reviews?)\b/i.test(line)) return value;
      }

      return "";
    },
    reviewCandidate(value: string): string {
      const text = value.replace(/\s+/g, " ").trim();
      if (!text) {
        return "";
      }
      const labelled = text.match(/([\d,]+)\s*(?:customer\s+)?(?:ratings?|reviews?)\b/i);
      if (labelled) {
        return labelled[1];
      }
      if (/out of\s*5/i.test(text)) {
        return "";
      }
      return "";
    },
    inferBrand(title: string): string | null {
      const firstWord = title.trim().split(/\s+/)[0];
      return firstWord || null;
    },
    uniqueElements(elements: HTMLElement[]): HTMLElement[] {
      return Array.from(new Set(elements));
    }
  };
  const selectors = [
    '[data-testid="product-card"]',
    ".zg-grid-general-faceout",
    ".p13n-sc-uncoverable-faceout",
    "#gridItemRoot",
    ".zg-item-immersion",
    '[data-asin]:not([data-asin=""])'
  ];
  const cards = h.uniqueElements(selectors.flatMap((selector) => Array.from(document.querySelectorAll<HTMLElement>(selector))));
  const rankedCards: Array<{ card: HTMLElement; link: string; asin: string; rank: number }> = [];
  const seen = new Set<string>();
  const probe = input.probe;

  cards.forEach((card, index) => {
    const link = h.firstHref(card, ['a[href*="/dp/"]', 'a[href*="/gp/product/"]', "a.a-link-normal"]);
    const asin = h.extractAsin(`${card.getAttribute("data-asin") ?? ""} ${link}`);
    if (!asin || seen.has(asin)) {
      return;
    }
    seen.add(asin);

    const rankText = h.textOf(card, [".zg-bdg-text", '[class*="zg-bdg-text"]', ".zg-badge-text"]) || h.findRankLine(card);
    const rank = h.parseInteger(rankText) ?? index + 1;
    if (!probe || rank <= probe.topN) rankedCards.push({ card, link, asin, rank });
  });

  let selected = rankedCards;
  if (probe) {
    const seenAsins = new Set(probe.seenAsins);
    selected = rankedCards.filter(({ asin }) => !seenAsins.has(asin));
    const counts = { inRange: rankedCards.length, unseen: selected.length };
    const settled = counts.inRange === probe.previousCounts?.inRange && counts.unseen === probe.previousCounts.unseen;
    const reachedTarget = counts.unseen >= probe.expectedOnPage;
    // A full page with overlapping ranks gets one settled observation before stopping.
    if (!probe.finalPass && !reachedTarget && !(settled && (counts.inRange >= probe.expectedOnPage || probe.stopOnStable))) {
      return counts;
    }
  }

  return selected.map<BestSellerProductInput>(({ card, link, asin, rank }) => {
    const image = card.querySelector<HTMLImageElement>("img");
    const title =
      h.textOf(card, [
        "._cDEzb_p13n-sc-css-line-clamp-4_2q2cc",
        "._cDEzb_p13n-sc-css-line-clamp-3_g3dy1",
        ".p13n-sc-truncate",
        "a span.a-size-base",
        "a span",
        "span.a-size-small"
      ]) ||
      image?.alt?.trim() ||
      asin;
    const priceText = h.priceTextOf(card, [
      ".a-price:not(.a-text-price):not(.basisPrice)",
      "._cDEzb_p13n-sc-price_3mJ9Z",
      ".p13n-sc-price"
    ]);
    const originalPriceText = h.priceTextOf(card, [".a-price.a-text-price", ".a-text-price"]);
    const couponText = h.findCouponText(card);
    const dealBadge = h.findDealBadge(card);
    const ratingText = h.textOf(card, ["i.a-icon-star-small span.a-icon-alt", "i.a-icon-star span.a-icon-alt", '[aria-label*="out of 5 stars"]']);
    const reviewText = h.findReviewText(card);

    return {
      rank,
      asin,
      title,
      brand: h.inferBrand(title),
      imageUrl: image?.src ?? "",
      productUrl: link ? h.absolutize(link) : `${window.location.origin}/dp/${asin}`,
      currentPrice: h.parsePrice(priceText),
      originalPrice: h.parsePrice(originalPriceText),
      couponText,
      currency: h.inferCurrency(priceText),
      rating: h.parseRating(ratingText),
      reviewCount: h.parseInteger(reviewText),
      isPrime: Boolean(card.querySelector('[aria-label*="Prime"], .s-prime, i.a-icon-prime')),
      dealBadge,
      bsrRank: rank,
      bsrCategory: input.categoryName
    };
  }).sort((a, b) => a.rank - b.rank);
}

export const probeBestSellerCards: (input: BestSellerCardInput & { probe: BestSellerCardProbe }) => BestSellerCardCounts | BestSellerProductInput[] = extractBestSellerCards;
