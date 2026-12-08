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
    extractImageUrl(image: HTMLImageElement | null): string {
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
    origin(): string {
      const locOrigin = typeof window !== "undefined" ? window.location?.origin ?? "" : "";
      return /^https?:\/\//i.test(locOrigin) ? locOrigin : "https://www.amazon.com";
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
        '[data-cy*="coupon" i]',
        ".a-color-price",
        ".savingsPercentage",
        ".a-badge-text",
        ".a-badge-label-inner"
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
      return root.innerText.split("\n").map((l) => l.trim()).find((line) => /^(?:#\s*\d+|n[r°º.]+\s*\d+|\d+\s*位)/i.test(line)) ?? "";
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
    findReviewText(root: HTMLElement): string {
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

      const lines = root.innerText.split("\n").map((line) => line.trim()).filter(Boolean);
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
    uniqueElements(elements: HTMLElement[]): HTMLElement[] {
      return Array.from(new Set(elements));
    }
  };
  const selectors = [
    '[data-testid="product-card"]',
    "#gridItemRoot",
    ".zg-item-immersion",
    ".zg-grid-general-faceout",
    ".p13n-sc-uncoverable-faceout",
    '[class*="_p13n-sc-uncoverable-faceout"]',
    '#zg-ordered-list [data-asin]:not([data-asin=""])',
    '.p13n-gridRow [data-asin]:not([data-asin=""])',
    'main [data-asin]:not([data-asin=""])'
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
        '[class*="_p13n-sc-css-line-clamp-4"]',
        '[class*="_p13n-sc-css-line-clamp-3"]',
        '[class*="_p13n-sc-css-line-clamp-"]',
        '[class*="_p13n-sc-truncate"]',
        ".p13n-sc-truncate",
        "a span.a-size-base",
        "a span",
        "span.a-size-small"
      ]) ||
      image?.alt?.trim() ||
      asin;
    const priceText = h.priceTextOf(card, [
      ".a-price:not(.a-text-price):not(.basisPrice)",
      '[class*="_p13n-sc-price"]',
      ".p13n-sc-price"
    ]);
    const originalPriceText = h.priceTextOf(card, [".a-price.a-text-price", ".a-text-price"]);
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
    const reviewText = h.findReviewText(card);

    return {
      rank,
      asin,
      title,
      brand: h.inferBrand(title),
      imageUrl: h.extractImageUrl(image),
      productUrl: link ? h.absolutize(link) : `${h.origin()}/dp/${asin}`,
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
