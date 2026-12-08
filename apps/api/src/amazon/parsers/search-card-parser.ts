import type { SerpProductInput } from "@amazon-monitor/shared";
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
  findReviewText,
  boughtInPastMonthPatterns,
  parseBoughtInPastMonth,
  normalizeCardBadge
} from "./parser-utils.js";

// Re-export shared utils so consumers can import from the parser barrel.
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
  findReviewText,
  boughtInPastMonthPatterns,
  parseBoughtInPastMonth,
  normalizeCardBadge
};

/** Badge-scoped containers: text inside these is a merchandising badge, not a title. */
export const CARD_BADGE_SELECTOR = [
  '[data-cy="badge-recipe"]',
  '[data-a-badge-type]',
  ".a-badge",
  ".a-badge-label",
  ".a-badge-label-inner",
  ".s-label-popover-default"
].join(", ");

export const SEARCH_CARD_SELECTOR = [
  '[data-component-type="s-search-result"][data-asin]',
  '[data-testid="product-card"]',
  ".s-result-item[data-asin]",
  '[data-asin]:not([data-asin=""])'
].join(", ");

export interface SearchResultMeta {
  /** Index of the first result on the page (1-based). */
  start: number;
  /** Index of the last result on the page. */
  end: number;
  /** Total result count, when Amazon prints a concrete number. */
  total: number | null;
  /** Results per page derived from the range (end - start + 1). */
  perPage: number;
  /** Raw header text, for diagnostics. */
  text: string;
}

/**
 * Read the "1-16 of over 10,000 results" header.
 *
 * The results-per-page figure is what the collector needs to decide whether a
 * SERP really is lazily appending more cards: the US layout ships 16 results per
 * page and appends nothing on scroll, so scrolling to 48 wastes time on every
 * page. (The total is also the only public "market size" figure Amazon prints.)
 */
export function extractSearchResultMeta(): SearchResultMeta | null {
  const infoBarSelectors = [
    '[data-component-type="s-result-info-bar"] h2',
    '[data-component-type="s-result-info-bar"] span'
  ];
  const fallbackSelectors = [
    '[data-component-type="s-search-results"] h2',
    "h2.a-size-base.a-color-base",
    ".s-breadcrumb h2",
    "span.a-color-state"
  ];
  const rangePattern = /(\d[\d., \u00A0\u202F]*)\s*[-\u2013]\s*(\d[\d., \u00A0\u202F]*)/;
  const resultHintPattern = /(?:results?|ergebniss?e?n?|r[ée]sultats?|resultados?|risultati|結果|件|\bof\b|\bvon\b|\bsur\b)/i;
  const toInt = (raw: string): number => Number(raw.replace(/[., \u00A0\u202F]/g, ""));
  const readCandidates = (selectors: string[], requireHint: boolean): SearchResultMeta | null => {
    for (const element of Array.from(document.querySelectorAll<HTMLElement>(selectors.join(", ")))) {
      if (element.closest('[data-component-type="s-search-result"], .s-result-item')) continue;
      const text = (element.innerText ?? element.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 200) continue;
      if (requireHint && !resultHintPattern.test(text)) continue;
      const match = rangePattern.exec(text);
      if (!match) continue;
      const start = toInt(match[1]);
      const end = toInt(match[2]);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 500) continue;
      const afterRange = text.slice(match.index + match[0].length);
      const beforeRange = text.slice(0, match.index);
      const numberRegex = /\d{1,3}(?:[., \u00A0\u202F]\d{3})+|\d+/g;
      const afterCandidates = (afterRange.match(numberRegex) ?? [])
        .map(toInt)
        .filter((value) => Number.isFinite(value) && value >= end);
      const totalCandidates = afterCandidates.length
        ? afterCandidates
        : (beforeRange.match(numberRegex) ?? []).map(toInt).filter((value) => Number.isFinite(value) && value >= end);
      return {
        start,
        end,
        total: totalCandidates.length ? Math.max(...totalCandidates) : null,
        perPage: end - start + 1,
        text
      };
    }
    return null;
  };
  return readCandidates(infoBarSelectors, false) ?? readCandidates(fallbackSelectors, true);
}

interface SearchCardProbe {
  targetCount: number;
  settledAtOrBelow?: number;
}

export function extractSearchCards(probe: SearchCardProbe): number | SerpProductInput[];
export function extractSearchCards(): SerpProductInput[];
export function extractSearchCards(probe?: SearchCardProbe): number | SerpProductInput[] {
  const rootSelector = [
    '[data-component-type="s-search-result"][data-asin]',
    '[data-testid="product-card"]',
    ".s-result-item[data-asin]",
    '[data-asin]:not([data-asin=""])'
  ].join(", ");
  const cardAncestorSelector = [
    '[data-component-type="s-search-result"]',
    '[data-testid="product-card"]',
    ".s-result-item",
    '[data-asin]:not([data-asin=""])'
  ].join(", ");
  const readCardAsin = (card: HTMLElement): string => {
    if (card.hasAttribute("data-asin")) {
      return card.getAttribute("data-asin")?.trim() ?? "";
    }
    const nestedAsin = card.querySelector<HTMLElement>('[data-asin]:not([data-asin=""])')?.getAttribute("data-asin")?.trim();
    if (nestedAsin) return nestedAsin;
    const link = card.querySelector<HTMLAnchorElement>('a[href*="/dp/"], a[href*="/gp/product/"]')?.getAttribute("href") ?? "";
    const match = link.match(/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
    return match?.[1]?.toUpperCase() ?? "";
  };
  const cards = Array.from(document.querySelectorAll<HTMLElement>(rootSelector)).filter(
    (card) => !card.closest("#navbar, #navFooter, #rhf") && !card.parentElement?.closest(cardAncestorSelector)
  );
  if (probe) {
    let count = 0;
    for (const card of cards) {
      if (readCardAsin(card)) count += 1;
    }
    if (count < probe.targetCount && (probe.settledAtOrBelow === undefined || count > probe.settledAtOrBelow)) {
      return count;
    }
  }
  // Inlined from parser-utils.ts for page.evaluate serialization
  // ── DOM helpers inlined here so Playwright's page.evaluate() serialization includes them ──
  const h = {
    origin(): string {
      const locOrigin = typeof window !== "undefined" ? window.location?.origin ?? "" : "";
      return /^https?:\/\//i.test(locOrigin) ? locOrigin : "https://www.amazon.com";
    },
    ratingTextOf(root: ParentNode, selectors: string[]): string {
      for (const selector of selectors) {
        const element = root.querySelector<HTMLElement>(selector);
        if (!element) continue;
        const value =
          element.getAttribute("aria-label")?.trim()
          || element.getAttribute("title")?.trim()
          || element.innerText?.trim()
          || element.textContent?.trim()
          || "";
        if (value) return value;
      }
      return "";
    },
    extractImageUrl(card: HTMLElement): string {
      const image =
        card.querySelector<HTMLImageElement>("img.s-image")
        ?? card.querySelector<HTMLImageElement>(".s-product-image-container img")
        ?? card.querySelector<HTMLImageElement>("img");
      if (!image) return "";
      const rawSrc = image.getAttribute("src")?.trim() || image.src?.trim() || "";
      if (rawSrc && !/^data:image\//i.test(rawSrc) && !/transparent-pixel|grey-pixel/i.test(rawSrc)) {
        return rawSrc;
      }
      const dataSrc = image.getAttribute("data-src")?.trim();
      if (dataSrc && !/^data:image\//i.test(dataSrc)) {
        return dataSrc;
      }
      const srcset = image.getAttribute("srcset")?.trim();
      if (srcset) {
        const candidates = srcset
          .split(",")
          .map((entry) => entry.trim().split(/\s+/)[0])
          .filter((entry) => Boolean(entry) && !/^data:image\//i.test(entry));
        if (candidates.length > 0) return candidates[candidates.length - 1];
      }
      const dynamicRaw = image.getAttribute("data-a-dynamic-image")?.trim();
      if (dynamicRaw) {
        try {
          const parsed = JSON.parse(dynamicRaw) as Record<string, [number, number]>;
          let bestUrl = "";
          let bestArea = -1;
          for (const [url, dims] of Object.entries(parsed)) {
            if (!url) continue;
            const area = Array.isArray(dims) ? Number(dims[0] || 0) * Number(dims[1] || 0) : 0;
            if (area >= bestArea) {
              bestArea = area;
              bestUrl = url;
            }
          }
          if (bestUrl) return bestUrl;
        } catch {
          // Ignore malformed dynamic-image JSON.
        }
      }
      return rawSrc && !/^data:image\//i.test(rawSrc) ? rawSrc : "";
    },
    isSponsoredCard(card: HTMLElement, title: string, cardText: string): boolean {
      if (
        card.matches('.AdHolder, [data-component-type="sp-sponsored-result"]')
        || card.querySelector('[data-component-type="sp-sponsored-result"], .AdHolder, .puis-sponsored-label-text, .s-sponsored-label-info-icon, [data-cy="sponsored-label"], a[href*="/sspa/click"]')
      ) {
        return true;
      }
      const labelRegex = /^(?:sponsored|gesponsert|anzeige|sponsoris[ée]e?|patrocinad[oa]|sponsorizzat[oa]|スポンサー(?:\s*プロダクト)?)(?:\s+(?:sponsored|gesponsert|anzeige|sponsoris[ée]e?|patrocinad[oa]|sponsorizzat[oa]|スポンサー(?:\s*プロダクト)?))?$/i;
      const ariaSponsoredRegex = /^(?:sponsored|gesponsert|anzeige|sponsoris[ée]e?|patrocinad[oa]|sponsorizzat[oa]|スポンサー(?:\s*プロダクト)?|view\s+sponsored\s+information.*|leave\s+ad\s+feedback.*|feedback\s+zur\s+anzeige.*|laisser\s+un\s+commentaire.*|dejar\s+comentarios.*|lascia\s+un\s+feedback.*|広告に関するフィードバック.*)$/i;
      for (const el of Array.from(card.querySelectorAll<HTMLElement>("[aria-label]"))) {
        if (el.closest("[hidden]")) continue;
        const aria = (el.getAttribute("aria-label") ?? "").replace(/\s+/g, " ").trim();
        if (aria && ariaSponsoredRegex.test(aria)) return true;
      }
      const labelSelectors = [
        ".puis-sponsored-label-text",
        ".s-sponsored-label-info-icon",
        ".s-label-popover-default",
        ".puis-label-popover-default",
        '[data-cy="sponsored-label"]',
        "span.a-color-secondary",
        ".a-row.a-spacing-micro span"
      ].join(", ");
      for (const el of Array.from(card.querySelectorAll<HTMLElement>(labelSelectors))) {
        if (el.closest("h2") || el.closest("[hidden]")) continue;
        const text = (el.innerText ?? "").replace(/\s+/g, " ").trim();
        if (text && text !== title && labelRegex.test(text)) return true;
      }
      const normalizedTitle = title.replace(/\s+/g, " ").trim();
      for (const line of cardText.split(/\r?\n/)) {
        const clean = line.replace(/\s+/g, " ").trim();
        if (clean && clean !== normalizedTitle && labelRegex.test(clean)) return true;
      }
      return false;
    },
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

        const offscreen = price.querySelector(".a-offscreen")?.textContent?.trim();
        if (offscreen && h.parsePrice(offscreen) !== null) return offscreen;

        const whole = price.querySelector(".a-price-whole")?.textContent?.trim();
        const fraction = price.querySelector(".a-price-fraction")?.textContent?.trim();
        if (whole && fraction && /^\d{1,2}$/.test(fraction)) {
          const wholeAmount = whole.replace(/[.,]$/, "");
          const separator = whole.match(/[.,]$/)?.[0] ?? (wholeAmount.includes(".") ? "," : ".");
          const symbol = price.querySelector(".a-price-symbol")?.textContent?.trim() ?? "";
          return `${symbol}${wholeAmount}${separator}${fraction}`;
        }

        const value = price.textContent?.trim();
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
        '[data-cy*="coupon" i]',
        ".a-color-price",
        ".savingsPercentage"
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
        '[data-cy*="badge" i]',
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
        // Standard coupon patterns (EN + EU/JP)
        /\bSave\s+(?:an?\s+)?(?:[$\u20AC\u00A3\u00A5\uFFE5]\s*[\d.,]+|[\d.,]+\s*[\u20AC\u00A3\u00A5\uFFE5]|(?:HKD|CAD|AUD|USD)\s*[\d.,]+|[\d.,]+\s*%)\s+with\s+coupon\b/i,
        /\b(?:Apply|Clip|Redeem|Use)\s+(?:an?\s+)?(?:[$\u20AC\u00A3\u00A5\uFFE5]\s*[\d.,]+|[\d.,]+\s*[\u20AC\u00A3\u00A5\uFFE5]|(?:HKD|CAD|AUD|USD)\s*[\d.,]+|[\d.,]+\s*%)?\s*coupon\b/i,
        // DE
        /\b(?:Sparen\s+Sie\s+|Extra\s+)?(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+)\s*(?:Rabatt\s*)?(?:mit\s+(?:diesem\s+)?)?(?:Rabatt)?(?:Coupon|Gutschein)(?:\s+(?:anwenden|aktivieren|einl[\u00F6o]sen))?\b/i,
        /\b(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+)\s*(?:Rabattgutschein|Gutschein)\b/i,
        /\b(?:Rabattgutschein|Coupon)\s+(?:anwenden|aktivieren|einl[\u00F6o]sen)\b/i,
        /\bmit\s+(?:diesem\s+)?(?:Coupon|Rabattgutschein)\b/i,
        // FR
        /(?<![A-Za-z\u00C0-\u00FF])(?:[\u00C9e]conomisez\s+|Suppl[\u00E9e]mentaire\s+)?(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+)\s*(?:avec\s+(?:le\s+|ce\s+)?)?coupon(?![A-Za-z\u00C0-\u00FF])/i,
        /\b(?:Utiliser|Appliquer)\s+(?:le\s+|un\s+)?coupon(?:\s+de\s+(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+))?(?![A-Za-z\u00C0-\u00FF])/i,
        /\bcoupon\s+de\s+(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+)(?![A-Za-z\u00C0-\u00FF])/i,
        // ES
        /\b(?:Ahorra\s+|Extra\s+)?(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+)\s*(?:de\s+descuento\s+)?(?:con\s+(?:el\s+)?)?cup[\u00F3o]n(?![A-Za-z\u00C0-\u00FF])/i,
        /\b(?:Aplicar|Usar|Canjear)\s+(?:el\s+|un\s+)?cup[\u00F3o]n(?:\s+de\s+(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+))?(?![A-Za-z\u00C0-\u00FF])/i,
        /\bcup[\u00F3o]n\s+de\s+(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+)(?![A-Za-z\u00C0-\u00FF])/i,
        // IT
        /\b(?:Risparmia\s+|Extra\s+)?(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+)\s*(?:di\s+sconto\s+)?(?:con\s+(?:il\s+)?)?coupon(?![A-Za-z\u00C0-\u00FF])/i,
        /\b(?:Applica|Usa|Utilizza)\s+(?:il\s+|un\s+)?coupon(?:\s+(?:di\s+)?(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+))?(?![A-Za-z\u00C0-\u00FF])/i,
        /\bcoupon\s+(?:di|da)\s+(?:[\d.,]+\s*(?:\u20AC|%)|\u20AC\s*[\d.,]+)(?![A-Za-z\u00C0-\u00FF])/i,
        // JP
        /[\d.,]+\s*(?:%|円)\s*(?:OFF\s*)?クーポン(?:\s*(?:あり|の適用|を利用|を適用))?/i,
        /クーポン(?:\s*[:：]\s*[\d.,]+\s*(?:%|円)\s*(?:OFF|割引)?|\s*(?:の適用|あり|を利用|を適用|を使う))/i,
        // Generic EN coupon fallbacks
        /\b(?:[$\u20AC\u00A3\u00A5\uFFE5]\s*[\d.,]+|[\d.,]+\s*[\u20AC\u00A3\u00A5\uFFE5]|(?:HKD|CAD|AUD|USD)\s*[\d.,]+|[\d.,]+\s*%)\s+(?:off\s+)?(?:with\s+)?coupon\b/i,
        // Extra coupon savings
        /\bExtra\s+(?:[$\u20AC\u00A3\u00A5\uFFE5]\s*[\d.,]+|[\d.,]+\s*[\u20AC\u00A3\u00A5\uFFE5]|[\d.,]+\s*%)\s+off\s+(?:with\s+)?coupon\b/i,
        /\bSave\s+(?:[$\u20AC\u00A3\u00A5\uFFE5]\s*[\d.,]+|[\d.,]+\s*[\u20AC\u00A3\u00A5\uFFE5]|[\d.,]+\s*%)\s+coupon\b/i,
        /\bclip\s+coupon\b/i,
        // Coupon applied automatically
        /\bcoupon\s+applied\s+(?:automatically\s+)?at\s+checkout\b/i,
        /\b(?:[$\u20AC\u00A3\u00A5\uFFE5]\s*[\d.,]+|[\d.,]+\s*[\u20AC\u00A3\u00A5\uFFE5]|[\d.,]+\s*%)\s+coupon\s+applied\b/i,
        /\b(?:with|use|redeem)\s+(?:this\s+)?coupon\b/i
      ];
    },
    dealPatterns(): RegExp[] {
      return [
        // Specific deal types (含 Prime Day / Big Deal Days 等亚马逊活动变体)
        /\b(?:limited\s+time\s+deal|prime[\s-]*exclusive\s+(?:deal|savings)|prime[\s-]*day'?s?[\s-]*(?:deals?|exclusive|savings|sale)|prime[\s-]*big[\s-]*deal[\s-]*days?|prime[\s-]*early[\s-]*access[\s-]*deal|prime[\s-]*member[\s-]*exclusive[\s-]*deal|deal\s+of\s+the\s+day|lightning\s+deal|black\s+friday\s+deal|cyber\s+monday\s+deal)\b/i,
        // Today's deals
        /\btoday'?s\s+deals?\b/i,
        // Deal badges
        /\b(?:hot\s+deal|special\s+deal|limited\s+offer)\b/i,
        // Save percentage patterns
        /\bSave\s+[\d.,]+\s*%(?:\s+(?:on\s+)?(?:this\s+)?(?:item|product))?(?![A-Za-z\u00C0-\u00FF])/i,
        // Limited time patterns
        /\blimited\s+time\b/i,
        // Generic deal (only if standalone)
        /^deal$/i,
        // DE / FR / ES / IT / JP localized deal badges
        /\b(?:befristetes\s+angebot|blitzangebot|angebot\s+des\s+tages|top-?angebot|prime[\s-]*angebot|exklusives\s+prime[\s-]*angebot|prime[\s-]*day[\s-]*angebot|black[\s-]*friday[\s-]*angebot|cyber[\s-]*monday[\s-]*angebot)\b/i,
        /^angebot$/i,
        /\b(?:offre\s+[àa]\s+dur[ée]e\s+limit[ée]e|offre\s+limit[ée]e|vente\s+flash|offre\s+du\s+jour|offre\s+star|offre\s+prime|offre\s+exclusive\s+prime|offre\s+black\s+friday)(?![A-Za-z\u00C0-\u00FF])/i,
        /^offre$/i,
        /\b(?:oferta\s+por\s+tiempo\s+limitado|oferta\s+flash|oferta\s+del\s+d[íi]a|oferta\s+top|oferta\s+prime|oferta\s+exclusiva\s+prime|oferta\s+black\s+friday)(?![A-Za-z\u00C0-\u00FF])/i,
        /^oferta$/i,
        /\b(?:offerta\s+a\s+tempo|offerta\s+lampo|offerta\s+del\s+giorno|offerta\s+top|offerta\s+prime|offerta\s+esclusiva\s+prime|offerta\s+black\s+friday)\b/i,
        /^offerta$/i,
        /(?:特選|数量限定|期間限定)?タイムセール|プライム会員限定セール|プライムデーセール|ブラックフライデーセール|スマイルセール/
      ];
    },
    cleanPromoText(value: string): string | null {
      const text = value.replace(/\s+/g, " ").replace(/(?:\bDetails\b|\bD[ée]tails\b|\bDetalles\b|\bDettagli\b|詳細).*$/i, "").trim();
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
      try { return new URL(href, h.origin()).toString(); } catch { return href; }
    },
    parsePrice(value: string): number | null {
      const cleaned = value
        .replace(/[$\u20AC\u00A3\u00A5\uFFE5\u5186]/g, "")
        .replace(/[\s\u00A0\u202F]/g, "");
      let token = cleaned.match(/\d[\d.,]*/)?.[0] ?? "";
      if (!token) return null;
      const lastDot = token.lastIndexOf(".");
      const lastComma = token.lastIndexOf(",");
      if (lastDot !== -1 && lastComma !== -1) {
        if (lastComma > lastDot) {
          token = token.replace(/\./g, "").replace(",", ".");
        } else {
          token = token.replace(/,/g, "");
        }
      } else if (lastComma !== -1) {
        if (/,\d{1,2}$/.test(token)) {
          token = token.replace(",", ".");
        } else {
          token = token.replace(/,/g, "");
        }
      } else if (lastDot !== -1) {
        if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(token)) {
          token = token.replace(/\./g, "");
        }
      }
      const match = token.match(/([0-9]+(?:\.[0-9]{1,2})?)/);
      return match ? Number(match[1]) : null;
    },
    inferCurrency(value: string): string {
      const trimmed = value.trim();
      const codeMatch = /(?:^|[^A-Za-z])(HKD|USD|CAD|AUD|GBP|EUR|JPY|SGD|MXN|BRL|NZD)(?![A-Za-z])/i.exec(trimmed);
      if (codeMatch) {
        return codeMatch[1].toUpperCase();
      }
      const compact = trimmed.replace(/\s+/g, "");
      const prefixed = /(?:^|[^A-Za-z])(CDN|CA|AU|US|C|A|S|HK|MX|R|NZ)\$/i.exec(compact);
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
      const match = compact.match(/[$\u00A3\u20AC\u00A5\uFFE5\u5186]/);
      if (match?.[0] === "\u00A3") return "GBP";
      if (match?.[0] === "\u20AC") return "EUR";
      if (match?.[0] === "\u00A5" || match?.[0] === "\uFFE5" || match?.[0] === "\u5186") return "JPY";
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
      const match = value.match(/(\d{1,3}(?:[.,， \t\u00A0\u202F]\d{3})+(?!\d)|\d+)/);
      if (!match) return null;
      return Number(match[1].replace(/[.,， \t\u00A0\u202F]/g, ""));
    },
    findReviewText(root: HTMLElement, cardText: string): string {
      const reviewLabelPattern = /\b(?:ratings?|reviews?|sternebeurteilungen?|bewertungen?|kundenbewertungen?|rezensionen?|[ée]valuations?|commentaires?(?:\s+client)?|avis|valoraciones?|calificaciones?|opiniones?|voti|valutazioni|recensioni)\b|(?:個の評価|件の評価|件のカスタマーレビュー|件のレビュー|評価|レビュー)/i;
      const reviewElements = root.querySelectorAll<HTMLElement>(
        'a[href*="customerReviews"], a[href*="product-reviews"], a[href*="#customerReviews"], a[href*="cm_cr"], [aria-label*="rating" i], [aria-label*="review" i], [aria-label*="Bewertung" i], [aria-label*="Beurteilung" i], [aria-label*="Rezension" i], [aria-label*="évaluation" i], [aria-label*="commentaire" i], [aria-label*="valoraci" i], [aria-label*="calificaci" i], [aria-label*="opini" i], [aria-label*="recension" i], [aria-label*="valutazion" i], [aria-label*="voti" i], [aria-label*="評価"], [aria-label*="レビュー"], [title*="rating" i], [title*="review" i], [title*="Bewertung" i], [title*="Beurteilung" i], [title*="評価"]'
      );

      for (const element of reviewElements) {
        const candidates = [
          element.getAttribute("aria-label") ?? "",
          element.getAttribute("title") ?? "",
          element.innerText ?? "",
          element.textContent ?? ""
        ];
        if (!reviewLabelPattern.test(candidates.join(" "))) continue;
        for (const candidate of candidates) {
          const value = h.reviewCandidate(candidate);
          if (value) return value;
        }
      }

      const lines = cardText.split("\n").map((line) => line.trim()).filter(Boolean);
      for (const line of lines) {
        const value = h.reviewCandidate(line);
        if (value && reviewLabelPattern.test(line)) return value;
      }

      return "";
    },
    reviewCandidate(value: string): string {
      const stripped = value
        .replace(/\s+/g, " ")
        .trim()
        .replace(/\d+(?:[.,]\d+)?\s*(?:out of|von|sur|de|su)\s*5(?:\s*(?:stars?|sterne[n]?|étoiles?|estrellas?|stelle))?/gi, " ")
        .replace(/5\s*(?:つ星|星)\s*のうち\s*\d+(?:[.,]\d+)?/g, " ");
      const text = stripped.replace(/\s+/g, " ").trim();
      if (!text) {
        return "";
      }
      const latin = text.match(
        /(\d{1,3}(?:[., \t\u00A0\u202F]\d{3})+|\d+)\s+(?:(?:customer|global(?:e|es|i)?)\s+)?(?:ratings?|reviews?|sternebeurteilungen?|bewertungen?|kundenbewertungen?|rezensionen?|[ée]valuations?|commentaires?(?:\s+client)?|avis|valoraciones?|calificaciones?|opiniones?|voti|valutazioni|recensioni)\b/i
      );
      if (latin) {
        return latin[1].trim();
      }
      const jp = text.match(/(\d[\d,]*)\s*(?:個の評価|件の評価|件のカスタマーレビュー|件のレビュー|評価|レビュー)/);
      if (jp) {
        return jp[1];
      }
      return "";
    },
    inferBrand(title: string): string | null {
      const firstWord = title.trim().split(/\s+/)[0];
      return firstWord || null;
    },
    // Shared logic from parser-utils.ts (inlined for page.evaluate)
    boughtInPastMonthPatterns(): RegExp[] {
      return [
        /\b([\d.,]+)\s*(k|m)?\+?\s*(?:bought|purchased)\s+in\s+past\s+month\b/i,
        /\b([\d.,]+)\s*(k|m)?\+?\s*mal\s+im\s+letzten\s+monat\s+gekauft\b/i,
        /\b([\d.,]+)\s*(k|m)?\+?\s*achet[ée]s?\s+au\s+cours\s+du\s+mois\s+dernier\b/i,
        /\b([\d.,]+)\s*(k|m)?\+?\s*comprados?\s+en\s+el\s+[úu]ltimo\s+mes\b/i,
        /\b([\d.,]+)\s*(k|m)?\+?\s*acquistati\s+nel\s+mese\s+scorso\b/i,
        /過去\s*1\s*か月で\s*([\d.,]+)\s*(k|m)?\s*(?:点|個)?購入/i
      ];
    },
    parseBoughtInPastMonth(value: string): number | null {
      const text = (value || "").replace(/\s+/g, " ").trim();
      if (!text) return null;
      let match: RegExpMatchArray | undefined;
      for (const pattern of h.boughtInPastMonthPatterns()) {
        match = text.match(pattern) ?? undefined;
        if (match) break;
      }
      const rawNumber = match?.[1]?.trim();
      if (!rawNumber) return null;
      const unit = (match?.[2] ?? "").toLowerCase();
      const base = unit ? Number(rawNumber.replace(/,/g, ".")) : Number(rawNumber.replace(/[.,]/g, ""));
      if (!Number.isFinite(base) || base < 0) return null;
      const multiplier = unit === "k" ? 1000 : unit === "m" ? 1000000 : 1;
      return Math.round(base * multiplier);
    },
    normalizeCardBadge(value: string): string | null {
      const text = (value || "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 80) return null;
      if (
        /amazon['\u2019]?s\s+choice/i.test(text)
        || /amazons\s+tipp/i.test(text)
        || /choix\s+d['\u2019]?amazon/i.test(text)
        || /opci[óo]n\s+amazon/i.test(text)
        || /scelta\s+amazon/i.test(text)
        || /amazon\s*おすすめ/i.test(text)
      ) {
        return "Amazon's Choice";
      }
      if (
        /overall\s+pick/i.test(text)
        || /gesamtempfehlung/i.test(text)
        || /choix\s+global/i.test(text)
        || /elecci[óo]n\s+general/i.test(text)
        || /scelta\s+complessiva/i.test(text)
      ) {
        return "Overall Pick";
      }
      if (
        /(?:#1\s+)?best\s*seller/i.test(text)
        || /(?:nr\.?\s*1\s+)?bestseller(?:\s+nr\.?\s*1)?/i.test(text)
        || /(?:n°\s*1\s+des\s+ventes|meilleures?\s+ventes?)/i.test(text)
        || /(?:n\.?º\s*1\s+)?m[áa]s\s+vendid[oa]s?/i.test(text)
        || /(?:n\.?\s*1\s+)?pi[ùu]\s+vendut[oi]/i.test(text)
        || /ベストセラー/i.test(text)
      ) {
        return "Best Seller";
      }
      if (
        /new\s+release/i.test(text)
        || /neuerscheinung/i.test(text)
        || /nouveaut[ée]/i.test(text)
        || /novedad/i.test(text)
        || /novit[àa]/i.test(text)
        || /新着ランキング|新着ニューリリース/i.test(text)
      ) {
        return "New Release";
      }
      return null;
    },
    findBoughtInPastMonth(cardText: string): number | null {
      const lines = cardText.split(/\r?\n/);
      for (const line of lines) {
        const value = h.parseBoughtInPastMonth(line);
        if (value !== null) return value;
      }
      return null;
    },
    findCardBadge(root: HTMLElement, cardText: string): string | null {
      const badgeSelector = '[data-cy="badge-recipe"], [data-a-badge-type], .a-badge, .a-badge-label, .a-badge-label-inner, .s-label-popover-default';
      for (const element of Array.from(root.querySelectorAll<HTMLElement>(badgeSelector))) {
        const badge = h.normalizeCardBadge(
          `${element.getAttribute("aria-label") ?? ""} ${element.innerText ?? ""} ${element.textContent ?? ""}`
        );
        if (badge) return badge;
      }
      // Some variants paint the badge as the first token of the card text. Only
      // the two unambiguous badges may be taken from free text: product titles
      // routinely contain the words "best seller".
      const firstLine = (cardText.split(/\r?\n/)[0] ?? "").slice(0, 80);
      const fallback = h.normalizeCardBadge(firstLine);
      return fallback === "Amazon's Choice" || fallback === "Overall Pick" ? fallback : null;
    },
    extractPriceFromInstructions(card: HTMLElement, cardText: string): string {
      const listPrefixPattern = /^(?:List|Typical|Was|UVP|Statt|Prix\s+conseill[ée]|Ancien\s+prix|Prix\s+de\s+vente\s+conseill[ée]|Precio\s+recomendado|PVPR|Prezzo\s+consigliato|Prezzo\s+mediano|参考価格|過去価格)\s*[:：]/i;
      const pricePattern = /(?:(?:HKD|USD|GBP|EUR|CAD|AUD|JPY|SGD|MXN|BRL|NZD)\s*)?(?:(?:CDN|CA|AU|US|C|A|S|HK|MX|R|NZ)?[$\u00A3\u20AC\u00A5\uFFE5]\s*)?\d+(?:[., \u00A0\u202F]\d{3})*(?:[.,]\d{1,2})?(?:\s*(?:[$\u00A3\u20AC\u00A5\uFFE5\u5186]|HKD|USD|GBP|EUR|CAD|AUD|JPY|SGD|MXN|BRL|NZD))?/;
      for (const priceDiv of Array.from(card.querySelectorAll<HTMLElement>(".puis-price-instructions-style .a-row.a-size-base.a-color-base"))) {
        const text = (priceDiv.innerText || priceDiv.textContent || "").trim();
        if (!text || listPrefixPattern.test(text)) continue;
        const match = text.match(pricePattern);
        if (match && h.parsePrice(match[0]) !== null) return match[0].trim();
      }
      const noFeaturedMatch = cardText.match(
        /(?:(?:HKD|USD|GBP|EUR|CAD|AUD|JPY|SGD|MXN|BRL|NZD)\s*)?(?:(?:CDN|CA|AU|US|C|A|S|HK|MX|R|NZ)?[$\u00A3\u20AC\u00A5\uFFE5]\s*)?\d+(?:[., \u00A0\u202F]\d{3})*(?:[.,]\d{1,2})?(?:\s*(?:[$\u00A3\u20AC\u00A5\uFFE5\u5186]|HKD|USD|GBP|EUR|CAD|AUD|JPY|SGD|MXN|BRL|NZD))?\s*\(\s*\d+\s*(?:used|new|offer|gebrauchte|Angebote?|d'occasion|offres?|usados?|ofertas?|usati|offerte|件の出品|中古品)/i
      );
      if (noFeaturedMatch) return noFeaturedMatch[0].replace(/\(.*$/, "").trim();
      return "";
    },
    extractListPriceFromInstructions(card: HTMLElement): string {
      const listLabelPattern = /(?:List|Typical|Was|UVP|Statt|Prix\s+conseill[ée]|Ancien\s+prix|Prix\s+de\s+vente\s+conseill[ée]|Precio\s+recomendado|PVPR|Prezzo\s+consigliato|Prezzo\s+mediano|参考価格|過去価格)\s*[:：]\s*((?:(?:HKD|USD|GBP|EUR|CAD|AUD|JPY|SGD|MXN|BRL|NZD)\s*)?(?:(?:CDN|CA|AU|US|C|A|S|HK|MX|R|NZ)?[$\u00A3\u20AC\u00A5\uFFE5]\s*)?\d+(?:[., \u00A0\u202F]\d{3})*(?:[.,]\d{1,2})?(?:\s*(?:[$\u00A3\u20AC\u00A5\uFFE5\u5186]|HKD|USD|GBP|EUR|CAD|AUD|JPY|SGD|MXN|BRL|NZD))?)/i;
      for (const priceDiv of Array.from(card.querySelectorAll<HTMLElement>(".puis-price-instructions-style .a-row.a-size-base.a-color-base"))) {
        const text = (priceDiv.innerText || priceDiv.textContent || "").trim();
        const match = text.match(listLabelPattern);
        if (match?.[1]) return match[1].trim();
      }
      return "";
    }
  };
  return cards
    .map<SerpProductInput | null>((card) => {
      const asin = readCardAsin(card);
      if (!asin) {
        return null;
      }

      const title = h.textOf(card, [
        '[data-cy="title-recipe"] h2 span',
        "h2 a span",
        "h2 span",
        ".a-size-medium.a-color-base.a-text-normal",
        ".a-size-base-plus.a-color-base.a-text-normal"
      ]);
      const link = h.firstHref(card, ['a[href*="/dp/"]', 'a[href*="/gp/product/"]', "h2 a", "a.a-link-normal.s-no-outline"]);
      const cardText = card.innerText || "";
      const priceText = h.priceTextOf(card, [".a-price:not(.a-text-price):not(.basisPrice)"]) || h.extractPriceFromInstructions(card, cardText);
      const originalPriceText = h.priceTextOf(card, [".a-price.a-text-price", ".a-text-price"]) || h.extractListPriceFromInstructions(card);
      const couponText = h.findCouponText(card);
      const dealBadge = h.findDealBadge(card);
      const ratingText = h.ratingTextOf(card, [
        "i.a-icon-star-small span.a-icon-alt",
        "i.a-icon-star-mini span.a-icon-alt",
        "i.a-icon-star span.a-icon-alt",
        '[class*="a-icon-star"] span.a-icon-alt',
        '[aria-label*="out of 5"]',
        '[aria-label*="von 5"]',
        '[aria-label*="sur 5"]',
        '[aria-label*="de 5"]',
        '[aria-label*="su 5"]',
        '[aria-label*="5つ星"]',
        '[aria-label*="stars" i]',
        '[aria-label*="Sterne" i]',
        '[aria-label*="étoiles" i]',
        '[aria-label*="estrellas" i]',
        '[aria-label*="stelle" i]'
      ]);
      const reviewText = h.findReviewText(card, cardText);
      const imageUrl = h.extractImageUrl(card);
      const isSponsored = h.isSponsoredCard(card, title, cardText);

      return {
        asin,
        title: title || asin,
        brand: h.inferBrand(title),
        imageUrl,
        productUrl: link ? h.absolutize(link) : `${h.origin()}/dp/${asin}`,
        currentPrice: h.parsePrice(priceText),
        originalPrice: h.parsePrice(originalPriceText),
        couponText,
        currency: h.inferCurrency(priceText),
        rating: h.parseRating(ratingText),
        reviewCount: h.parseInteger(reviewText),
        isSponsored,
        isPrime: Boolean(card.querySelector('[aria-label*="Prime"], .s-prime, i.a-icon-prime')),
        dealBadge,
        deliveryText: h.textOf(card, ['[data-cy="delivery-recipe"]', '[data-cy="delivery-block"]', ".a-color-base.a-text-bold"]),
        cardBadge: h.findCardBadge(card, cardText),
        boughtInPastMonth: h.findBoughtInPastMonth(cardText)
      };
    })
    .filter((item): item is SerpProductInput => item !== null);
}

export const probeSearchCards: (probe: SearchCardProbe) => number | SerpProductInput[] = extractSearchCards;
