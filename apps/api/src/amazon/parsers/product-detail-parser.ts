import type { IceTypeTag, ProductRanking, RatingDistribution } from "@amazon-monitor/shared";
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
  findReviewText
};

interface ProductDetailPayload {
  title: string | null;
  brand: string | null;
  storeUrl: string | null;
  couponText: string | null;
  dealBadge: string | null;
  currentPrice: number | null;
  originalPrice: number | null;
  currency: string | null;
  rating: number | null;
  reviewCount: number | null;
  iceType: IceTypeTag | null;
  bsrRank: number | null;
  bsrCategory: string | null;
  bsrText: string | null;
  bestsellerRanks: ProductRanking[];
  /** Detail-page merchandising badge (Amazon's Choice / Overall Pick / Best Seller). */
  cardBadge: string | null;
  /** "1K+ bought in past month" social proof normalised to a count (1000). */
  boughtInPastMonth: number | null;
  /** Seller / shipper line from the buy box. */
  sellerText: string | null;
  /** Availability banner text as rendered. */
  availabilityText: string | null;
  /** Star mix of the ratings histogram, when the page renders one. */
  ratingDistribution: RatingDistribution | null;
  /** Listing-asset flags (A+ module / product video / brand story). */
  hasAplusContent: boolean;
  hasVideo: boolean;
  hasBrandStory: boolean;
  /** "Date first available" (or "Im Angebot von amazon.de seit"), ISO date. */
  dateFirstAvailable: string | null;
}

export interface RequiredDetailMetrics {
  rating: boolean;
  reviewCount: boolean;
}

export function extractProductDetailRanks(required: RequiredDetailMetrics): ProductDetailPayload | null;
export function extractProductDetailRanks(): ProductDetailPayload;
export function extractProductDetailRanks(required?: RequiredDetailMetrics): ProductDetailPayload | null {
  // Inlined from parser-utils.ts for page.evaluate serialization
  // All helper functions below (couponPatterns, dealPatterns, parsePrice, inferCurrency,
  // parseRating, cleanPromoText, promoMatch, absolutize, etc.) are duplicated inline
  // because this function is serialized by Playwright's page.evaluate().
  const pageRating = parseRating(findRatingText());
  const pageReviewCount = parseReviewCount(findReviewCountText());
  // While polling, skip the full document scan until the missing DOM values are ready.
  if (required && ((required.rating && pageRating === null) || (required.reviewCount && pageReviewCount === null))) {
    return null;
  }
  const embeddedAverageCustomerReviews = pageRating === null || pageReviewCount === null
    ? findEmbeddedAverageCustomerReviews()
    : null;
  const rating = pageRating ?? embeddedAverageCustomerReviews?.rating ?? null;
  const reviewCount = pageReviewCount ?? embeddedAverageCustomerReviews?.reviewCount ?? null;

  let pageText: string | undefined;
  function readPageText(): string {
    return pageText ??= document.body?.innerText ?? "";
  }

  const rankLabel = /Best Sellers Rank/i;
  const salesRankElement = document.querySelector<HTMLElement>("#SalesRank");
  let rankSourceText = salesRankElement?.innerText;
  // The legacy scan also reads non-rendered elements, whose innerText can be raw text.
  if (!salesRankElement && (rankLabel.test(readPageText()) ||
    /Best\s+Sellers\s+Rank/i.test(document.documentElement?.textContent ?? ""))) {
    for (const element of document.querySelectorAll<HTMLElement>("li, tr, div")) {
      const text = element.innerText;
      if (rankLabel.test(text)) {
        rankSourceText = text;
        break;
      }
    }
  }
  const rankText = cleanRankText(rankSourceText || snippetAfter(readPageText(), "Best Sellers Rank", 1000));
  const title = findTitleText();
  const priceText = findCurrentPriceText();
  const originalPriceText = findOriginalPriceText();
  const storeUrl = findStoreUrl();
  const brand = findBrandText();
  const iceType = findIceType(title);
  const couponText = findCouponText();
  const dealBadge = findDealBadge();
  const sellerText = findSellerText();
  const availabilityText = findAvailabilityText();
  const ratingDistribution = findRatingDistribution();
  const listingAssets = findListingAssets();
  const dateFirstAvailable = findDateFirstAvailable();
  const rankRegex = /#\s*([\d,]+)\s+in\s+([^\n(#]+)(?:\s*\([^)]*\))?/gi;
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/gp/bestsellers/"]')).map((link) => ({
    text: link.innerText.trim(),
    url: absolutize(link.getAttribute("href") ?? "")
  }));
  const ranks: ProductRanking[] = [];
  let match: RegExpExecArray | null;

  while ((match = rankRegex.exec(rankText)) !== null) {
    const category = cleanCategory(match[2]);
    const rank = Number(match[1].replace(/,/g, ""));
    if (!category || Number.isNaN(rank)) {
      continue;
    }
    ranks.push({
      rank,
      category,
      url: links.find((link) => link.text.includes(category) || category.includes(link.text))?.url ?? null
    });
  }

  const primary = ranks.at(-1) ?? ranks[0] ?? null;
  return {
    title,
    brand,
    storeUrl,
    couponText,
    dealBadge,
    currentPrice: parsePrice(priceText),
    originalPrice: parsePrice(originalPriceText),
    currency: inferCurrency(priceText),
    rating,
    reviewCount,
    iceType,
    bsrRank: primary?.rank ?? null,
    bsrCategory: primary?.category ?? null,
    bsrText: rankText || null,
    bestsellerRanks: ranks,
    cardBadge: findCardBadge(),
    boughtInPastMonth: findBoughtInPastMonth(),
    sellerText,
    availabilityText,
    ratingDistribution,
    hasAplusContent: listingAssets.aplus,
    hasVideo: listingAssets.video,
    hasBrandStory: listingAssets.brandStory,
    dateFirstAvailable
  };

  /**
   * "Date first available" from the product-details bullets.
   *
   * Amazon labels it differently per site ("Date First Available", "Im Angebot von
   * amazon.de seit", "Date de première disponibilité", …). The value is normalised
   * to YYYY-MM-DD because the raw text is locale-formatted ("June 21, 2024",
   * "21. Juni 2024", "2024年6月21日"). A listing age is the cheapest way to tell a
   * new entrant from an established product.
   */
  function findDateFirstAvailable(): string | null {
    const labelPattern = /(date first available|im angebot von amazon[a-z.]* seit|datum der ersten verf[üu]gbarkeit|date de premi[èe]re disponibilit[ée]|data di prima disponibilit[àa]|fecha de primera disponibilidad|発売日|取扱開始日|首次上架|上市时间)/i;
    const rowSelectors = [
      "#detailBullets_feature_div li",
      "#productDetails_detailBullets_sections1 tr",
      "#productDetails_db_sections tr",
      "#detailBulletsWrapper_feature_div li",
      "#prodDetails tr",
      "#productDetails_techSpec_section_1 tr"
    ];
    for (const row of Array.from(document.querySelectorAll<HTMLElement>(rowSelectors.join(", ")))) {
      const text = (row.innerText ?? row.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!labelPattern.test(text)) {
        continue;
      }
      const value = text.replace(labelPattern, "").replace(/^[:\-\u2013\s]+/, "").trim();
      const parsed = parseFirstAvailableDate(value);
      if (parsed) {
        return parsed;
      }
    }
    const bodyText = readPageText();
    const inline = labelPattern.exec(bodyText);
    if (inline) {
      const snippet = bodyText.slice(inline.index, inline.index + 120).split("\n")[0] ?? "";
      const value = snippet.replace(labelPattern, "").replace(/^[:\-\u2013\s]+/, "").trim();
      return parseFirstAvailableDate(value);
    }
    return null;
  }

  function parseFirstAvailableDate(text: string): string | null {
    if (!text) return null;
    const iso = /((?:19|20)\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
    if (iso) return formatIsoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    const dmy = /(\d{1,2})[-/.](\d{1,2})[-/.]((?:19|20)\d{2})/.exec(text);
    if (dmy) return formatIsoDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
    const japanese = /((?:19|20)\d{2})年(\d{1,2})月(\d{1,2})日/.exec(text);
    if (japanese) return formatIsoDate(Number(japanese[1]), Number(japanese[2]), Number(japanese[3]));

    const months: Record<string, number> = {
      january: 1, jan: 1, januar: 1, janvier: 1, enero: 1, gennaio: 1,
      february: 2, feb: 2, februar: 2, février: 2, fevrier: 2, febrero: 2, febbraio: 2,
      march: 3, mar: 3, "märz": 3, maerz: 3, mars: 3, marzo: 3,
      april: 4, apr: 4, avril: 4, abril: 4, aprile: 4,
      may: 5, mai: 5, mayo: 5, maggio: 5,
      june: 6, jun: 6, juni: 6, juin: 6, junio: 6, giugno: 6,
      july: 7, jul: 7, juli: 7, juillet: 7, julio: 7, luglio: 7,
      august: 8, aug: 8, août: 8, aout: 8, agosto: 8,
      september: 9, sep: 9, sept: 9, septembre: 9, septiembre: 9, setiembre: 9, settembre: 9,
      october: 10, oct: 10, oktober: 10, okt: 10, octobre: 10, octubre: 10, ottobre: 10,
      november: 11, nov: 11, novembre: 11, noviembre: 11,
      december: 12, dec: 12, dezember: 12, dez: 12, décembre: 12, decembre: 12, diciembre: 12, dicembre: 12
    };
    const tokens = text.toLowerCase().match(/[a-zäöüßà-ÿ]+/g) ?? [];
    const monthKey = tokens.find((token) => months[token] !== undefined);
    if (!monthKey) return null;
    const year = /((?:19|20)\d{2})/.exec(text)?.[1];
    if (!year) return null;
    const dayCandidate = (text.match(/\d{1,2}/g) ?? []).find((value) => value !== year && Number(value) >= 1 && Number(value) <= 31);
    return formatIsoDate(Number(year), months[monthKey], dayCandidate ? Number(dayCandidate) : 1);
  }

  function formatIsoDate(year: number, month: number, day: number): string | null {
    if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
    if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  /**
   * Listing-asset flags. These blocks are optional per listing and are the fastest
   * read on "is this competitor investing in the page": A+ modules, a product
   * video, and the brand-story module (often only present on Brand Registered
   * listings). All three are boolean observations of the loaded document.
   */
  function findListingAssets(): { aplus: boolean; video: boolean; brandStory: boolean } {
    return {
      aplus: has([
        "#aplus",
        "#aplus_feature_div",
        "#aplus3p_feature_div",
        "#aplusBrandStory_feature_div",
        "[data-aplus-module]",
        ".aplus-module",
        "#productDescription_feature_div .aplus-v2"
      ]),
      video: has([
        "#videoBlock",
        "#vse-related-videos",
        "#vse-player-container",
        ".vse-player-container",
        "[data-video-url]",
        "#main-video-container",
        "#videoCount"
      ]),
      brandStory: has([
        "#brandStory_feature_div",
        "#aplusBrandStory_feature_div",
        "[data-csa-c-content-id='brand-story']",
        "[data-csa-c-content-id='brandStory']",
        "#aplus_feature_div .aplus-brand-story"
      ])
    };

    // Keep tsx's generated name annotation after the return in the Playwright callback.
    function has(selectors: string[]): boolean {
      return selectors.some((selector) => document.querySelector(selector) !== null);
    }
  }

  /**
   * Rating histogram ("5 star 70%, …"). Amazon renders it as `#histogramTable`
   * (table or role=table), one row per star level. The star level comes from the
   * row's aria-label ("5 stars represent 70% of rating") or the leading digit of
   * the row text; the percentage is the first `NN%` in the row.
   *
   * Partial histograms are common (zero rows are omitted), so missing levels are
   * filled with 0 — but fewer than three known levels is treated as "not read"
   * rather than "all zeros", which would otherwise look like a broken product.
   */
  function findRatingDistribution(): { fiveStar: number; fourStar: number; threeStar: number; twoStar: number; oneStar: number } | null {
    const container = document.querySelector<HTMLElement>("#histogramTable, [data-hook='histogram'], #reviewsMedley #histogramTable");
    if (!container) {
      return null;
    }
    const rows = Array.from(container.querySelectorAll<HTMLElement>("tr, [role='row'], li"));
    const levels = new Map<number, number>();
    for (const row of rows) {
      const text = `${row.innerText ?? row.textContent ?? ""} ${row.getAttribute("aria-label") ?? ""}`.replace(/\s+/g, " ").trim();
      if (!text) continue;
      const aria = row.getAttribute("aria-label") ?? row.querySelector("[aria-label]")?.getAttribute("aria-label") ?? "";
      const levelMatch = /([1-5])\s*(?:stars?|sterne[n]?|étoiles?|estrellas?|stelle|stelle[n]?|つ星|星)/i.exec(`${aria} ${text}`)
        ?? /^([1-5])\b/.exec(text);
      const percentMatch = /(\d{1,3}(?:[.,]\d+)?)\s*%/.exec(text) ?? /([\d.]+)\s*percent/i.exec(aria);
      if (!levelMatch || !percentMatch) continue;
      const level = Number(levelMatch[1]);
      const percent = Number(percentMatch[1].replace(",", "."));
      if (!Number.isFinite(level) || level < 1 || level > 5 || !Number.isFinite(percent) || percent < 0 || percent > 100) {
        continue;
      }
      levels.set(level, Math.round(percent));
    }
    if (levels.size < 3) {
      return null;
    }
    return {
      fiveStar: levels.get(5) ?? 0,
      fourStar: levels.get(4) ?? 0,
      threeStar: levels.get(3) ?? 0,
      twoStar: levels.get(2) ?? 0,
      oneStar: levels.get(1) ?? 0
    };
  }

  /**
   * Who sells / ships the item. The classic `#merchant-info` block already says
   * it in one sentence ("Sold by X and Fulfilled by Amazon."); the newer
   * tabular buy box splits it into "Ships from" / "Sold by" rows.
   */
  function findSellerText(): string | null {
    const merchant = textFromSelectors(["#merchant-info", "#qualifiedBuybox #merchant-info"]);
    const compactMerchant = normalizeDetailText(merchant);
    if (compactMerchant) {
      return compactMerchant;
    }
    const pairs: string[] = [];
    for (const row of Array.from(document.querySelectorAll<HTMLElement>("#tabular-buybox .tabular-buybox-container, #tabular-buybox .tabular-buybox-column"))) {
      const text = normalizeDetailText(row.innerText ?? row.textContent ?? "");
      if (text) pairs.push(text);
    }
    if (pairs.length) {
      return normalizeDetailText(Array.from(new Set(pairs)).join(" · "));
    }
    // The brand byline is deliberately NOT a fallback: "Visit the Acme Store" is
    // the brand, not the buy-box seller.
    const sellerProfile = textFromSelectors(["#sellerProfileTriggerId"]);
    return normalizeDetailText(sellerProfile);
  }

  /** Availability banner ("In Stock", "Only 3 left in stock - order soon", …). */
  function findAvailabilityText(): string | null {
    const availability = textFromSelectors(["#availability", "#outOfStock", "#availability_feature_div .a-color-success"]);
    return normalizeDetailText(availability);
  }

  function normalizeDetailText(value: string): string | null {
    const text = (value ?? "").replace(/\s+/g, " ").trim();
    return text ? text.slice(0, 120) : null;
  }

  /**
   * Merchandising badge. Detail pages publish it in dedicated containers —
   * `#acBadge_feature_div` (Amazon's Choice / Overall Pick) and
   * `#zeitgeistBadge_feature_div` (#1 Best Seller) — so the title text can never
   * be mistaken for a badge.
   */
  function findCardBadge(): string | null {
    const containers = Array.from(
      document.querySelectorAll<HTMLElement>(
        "#acBadge_feature_div, #zeitgeistBadge_feature_div, .ac-badge-rectangle, .ac-badge-text-primary, [data-cy='badge']"
      )
    );
    for (const container of containers) {
      const badge = normalizeBadge(`${container.innerText ?? ""} ${container.textContent ?? ""}`);
      if (badge) return badge;
    }
    return null;
  }

  function normalizeBadge(value: string): string | null {
    const text = value.replace(/\s+/g, " ").trim();
    if (!text || text.length > 80) return null;
    if (/amazon['\u2019]?s\s+choice/i.test(text)) return "Amazon's Choice";
    if (/overall\s+pick/i.test(text)) return "Overall Pick";
    if (/(?:#1\s+)?best\s*seller/i.test(text)) return "Best Seller";
    if (/new\s+release/i.test(text)) return "New Release";
    return null;
  }

  /**
   * Amazon's "x+ bought in past month" line. The dedicated social-proof block is
   * read first; the document scan only runs when that block is absent (older
   * layouts), because `body.innerText` is expensive on a product page.
   */
  function findBoughtInPastMonth(): number | null {
    const container = document.querySelector<HTMLElement>("#socialProofingAsinFaceout_feature_div");
    const text = container ? `${container.innerText ?? ""} ${container.textContent ?? ""}` : readPageText();
    for (const line of text.split(/\r?\n/)) {
      const value = parseBought(line);
      if (value !== null) return value;
    }
    return null;
  }

  function parseBought(value: string): number | null {
    const text = value.replace(/\s+/g, " ").trim();
    if (!text) return null;
    const patterns = [
      /\b([\d.,]+)\s*(k|m)?\+?\s*(?:bought|purchased)\s+in\s+past\s+month\b/i,
      /\b([\d.,]+)\s*(k|m)?\+?\s*mal\s+im\s+letzten\s+monat\s+gekauft\b/i,
      /\b([\d.,]+)\s*(k|m)?\+?\s*achet[ée]s?\s+au\s+cours\s+du\s+mois\s+dernier\b/i,
      /\b([\d.,]+)\s*(k|m)?\+?\s*comprados?\s+en\s+el\s+[úu]ltimo\s+mes\b/i,
      /\b([\d.,]+)\s*(k|m)?\+?\s*acquistati\s+nel\s+mese\s+scorso\b/i,
      /過去\s*1\s*か月で\s*([\d.,]+)\s*(k|m)?\s*(?:点|個)?購入/i
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      const rawNumber = match?.[1]?.trim();
      if (!rawNumber) continue;
      const unit = (match?.[2] ?? "").toLowerCase();
      const base = unit ? Number(rawNumber.replace(/,/g, ".")) : Number(rawNumber.replace(/[.,]/g, ""));
      if (!Number.isFinite(base) || base < 0) continue;
      const multiplier = unit === "k" ? 1000 : unit === "m" ? 1000000 : 1;
      return Math.round(base * multiplier);
    }
    return null;
  }

  function findTitleText(): string | null {
    const value = textFromSelectors(["#productTitle", "#title span", "#centerCol h1 span"]);
    return value || null;
  }

  function findCurrentPriceText(): string {
    const selectors = [
      "#corePrice_feature_div .a-offscreen",
      "#corePriceDisplay_desktop_feature_div .a-offscreen",
      "#apex_desktop .a-price .a-offscreen",
      "#newAccordionRow .a-price .a-offscreen",
      "#priceblock_ourprice",
      "#priceblock_dealprice",
      '[data-a-color="price"] .a-offscreen',
      ".a-price .a-offscreen"
    ];
    for (const selector of selectors) {
      const value = document.querySelector<HTMLElement>(selector)?.innerText?.trim() || document.querySelector<HTMLElement>(selector)?.textContent?.trim();
      if (value && parsePrice(value) !== null) {
        return value;
      }
    }
    const displayedPrice = document.querySelector<HTMLInputElement>('input[name="displayedPrice"]')?.value?.trim();
    return displayedPrice && parsePrice(displayedPrice) !== null ? displayedPrice : "";
  }

  function findOriginalPriceText(): string {
    const selectors = [
      "#corePriceDisplay_desktop_feature_div .basisPrice .a-offscreen",
      "#corePrice_feature_div .basisPrice .a-offscreen",
      ".basisPrice .a-offscreen",
      ".a-text-price .a-offscreen",
      "#listPrice"
    ];
    for (const selector of selectors) {
      const value = document.querySelector<HTMLElement>(selector)?.innerText?.trim() || document.querySelector<HTMLElement>(selector)?.textContent?.trim();
      if (value && parsePrice(value) !== null) {
        return value;
      }
    }
    return "";
  }

  function findBrandText(): string | null {
    // 1. Try Store link first (most accurate)
    const storeLink = findStoreLink();
    if (storeLink) {
      const storeBrand = cleanBrand(storeLink.innerText || storeLink.textContent);
      if (storeBrand) {
        return storeBrand;
      }
    }

    // 2. Try byline elements
    const byline = textFromSelectors(["#bylineInfo", "#brandByline_feature_div a", "#brandByline_feature_div", "#brand"]);
    const bylineBrand = cleanBrand(byline);
    if (bylineBrand) {
      return bylineBrand;
    }

    // 3. Try product details tables
    const rowSelectors = [
      "#productOverview_feature_div tr",
      "#poExpander tr",
      "#prodDetails tr",
      "#productDetails_techSpec_section_1 tr",
      "#productDetails_detailBullets_sections1 tr",
      "#detailBullets_feature_div li"
    ];
    for (const row of Array.from(document.querySelectorAll<HTMLElement>(rowSelectors.join(", ")))) {
      const labels = Array.from(row.querySelectorAll<HTMLElement>("th, .a-text-bold, .a-size-base.a-text-bold, span"))
        .map((element) => element.innerText?.trim() || element.textContent?.trim() || "")
        .filter(Boolean);
      const rowText = row.innerText?.trim() || row.textContent?.trim() || "";
      if (![...labels, rowText].some((text) => /^(?:Brand|Brand Name|Manufacturer)\b/i.test(text.replace(/\s*:\s*$/, "")))) {
        continue;
      }

      const inline = rowText.match(/(?:Brand|Brand Name|Manufacturer)\s*:?\s*([^\n]+)/i)?.[1];
      const inlineBrand = cleanBrand(inline);
      if (inlineBrand) {
        return inlineBrand;
      }

      const cells = Array.from(row.querySelectorAll<HTMLElement>("td, .po-break-word, .a-span9, span"))
        .map((element) => element.innerText?.trim() || element.textContent?.trim() || "")
        .filter(Boolean);
      for (const cell of cells) {
        const brand = cleanBrand(cell);
        if (brand && !/^(?:Brand|Brand Name|Manufacturer)$/i.test(brand)) {
          return brand;
        }
      }
    }

    return null;
  }

  function findStoreUrl(): string | null {
    const href = findStoreLink()?.getAttribute("href")?.trim() ?? "";
    if (!href || /\/(?:dp|gp\/product)\//i.test(href)) {
      return null;
    }
    return absolutize(href);
  }

  function findStoreLink(): HTMLAnchorElement | null {
    const selectors = [
      '#bylineInfo[href*="/stores/"]',
      '#brandByline_feature_div a[href*="/stores/"]',
      'a[href*="/stores/"]',
      "#bylineInfo[href]",
      "#brandByline_feature_div a[href]",
      "#brand[href]"
    ];
    for (const selector of selectors) {
      const link = document.querySelector<HTMLAnchorElement>(selector);
      if (link?.getAttribute("href")?.trim()) {
        return link;
      }
    }
    return null;
  }

  function textFromSelectors(selectors: string[]): string {
    for (const selector of selectors) {
      const element = document.querySelector<HTMLElement>(selector);
      const value = element?.innerText?.trim() || element?.textContent?.trim() || "";
      if (value) {
        return value;
      }
    }
    return "";
  }

  function cleanBrand(value: string | null | undefined): string | null {
    let text = value?.replace(/\s+/g, " ").trim() ?? "";
    text = text
      .replace(/^Visit the\s+/i, "")
      .replace(/\s+Store$/i, "")
      .replace(/^Brand(?:\s+Name)?\s*:?\s*/i, "")
      .replace(/^by\s+/i, "")
      .trim();
    if (!text || text.length > 80) {
      return null;
    }
    if (/^(?:Customer Reviews|Best Sellers Rank|ASIN|Date First Available)$/i.test(text)) {
      return null;
    }
    return text;
  }

  function findCouponText(): string | null {
    return findPromoText(
      [
        "#couponFeatureDiv",
        "#promoPriceBlockMessage_feature_div",
        "#reinvent_price_desktop_pickupMessage",
        "#applicablePromotionList",
        "#corePrice_desktop .savingsPercentage",
        "#corePrice_desktop .a-color-price",
        "#couponAccordionRow",
        "#centerCol",
        "#rightCol",
        "#buybox",
        '[id*="coupon" i]',
        '[class*="coupon" i]',
        '[aria-label*="coupon" i]',
        '[title*="coupon" i]',
        '[data-a-badge-type="coupon"]'
      ],
      couponPatterns()
    );
  }

  function findDealBadge(): string | null {
    return findPromoText(
      [
        "#dealBadge_feature_div",
        "#dealBadgeSupportingText",
        "#priceblock_dealprice",
        "#dealsAccordionRow",
        "#primeExclusivePricingMessage_feature_div",
        "#centerCol",
        "#rightCol",
        "#buybox",
        ".dealBadge",
        '[id*="deal" i]',
        '[class*="deal" i]',
        '[class*="badge"]',
        '[aria-label*="deal" i]',
        '[title*="deal" i]',
        ".a-badge-text",
        '[data-a-badge-type="deal"]'
      ],
      dealPatterns()
    );
  }

  function findPromoText(selectors: string[], patterns: RegExp[], excludePattern?: RegExp): string | null {
    const candidates: string[] = [];
    for (const element of Array.from(document.querySelectorAll<HTMLElement>(selectors.join(", ")))) {
      if (isSponsoredOrRecommendationElement(element)) {
        continue;
      }
      candidates.push(
        element.getAttribute("aria-label") ?? "",
        element.getAttribute("title") ?? "",
        element.innerText ?? "",
        element.textContent ?? ""
      );
    }
    const compactCandidates = candidates.map((candidate) => candidate.trim()).filter(Boolean);
    const promoCandidates = compactCandidates.flatMap((candidate, index) =>
      compactCandidates[index + 1] ? [candidate, `${candidate}\n${compactCandidates[index + 1]}`] : [candidate]
    );
    for (const candidate of promoCandidates) {
      if (excludePattern && excludePattern.test(candidate)) {
        continue;
      }
      const value = promoMatch(candidate, patterns);
      if (value) return value;
    }
    return null;
  }

  function promoMatch(value: string, patterns: RegExp[]): string | null {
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
        const candidate = cleanPromoText(match?.[0] ?? (pattern.test(text) ? text : ""));
        if (candidate) return candidate;
      }
    }
    return null;
  }

  function couponPatterns(): RegExp[] {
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
  }

  function dealPatterns(): RegExp[] {
    return [
      // Specific deal types (含 Prime Day / Big Deal Days 等亚马逊活动变体)
      /\b(?:limited\s+time\s+deal|prime[\s-]*exclusive\s+(?:deal|savings)|prime[\s-]*day'?s?[\s-]*(?:deals?|exclusive|savings|sale)|prime[\s-]*big[\s-]*deal[\s-]*days?|prime[\s-]*early[\s-]*access[\s-]*deal|prime[\s-]*member[\s-]*exclusive[\s-]*deal|deal\s+of\s+the\s+day|lightning\s+deal|black\s+friday\s+deal|cyber\s+monday\s+deal)\b/i,
      // Today's deals
      /\btoday'?s\s+deals?\b/i,
      // Deal badges
      /\b(?:deal|hot\s+deal|special\s+deal|limited\s+offer)\b/i,
      // Save percentage patterns
      /\bSave\s+[\d.]+%\s+(?:on\s+)?(?:this\s+)?(?:item|product)?\b/i,
      // Limited time patterns
      /\blimited\s+time\b/i,
      // Generic deal (only if standalone)
      /^deal$/i
    ];
  }

  function cleanPromoText(value: string): string | null {
    const text = value.replace(/\s+/g, " ").replace(/\bDetails\b.*$/i, "").trim();
    return text && text.length <= 90 ? text : null;
  }

  function parsePrice(value: string): number | null {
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
  }

  function inferCurrency(value: string): string | null {
    const trimmed = value.trim().replace(/\s+/g, "");
    if (!trimmed) return null;
    if (/HKD/i.test(trimmed)) return "HKD";
    if (/USD/i.test(trimmed)) return "USD";
    if (/CAD/i.test(trimmed)) return "CAD";
    if (/AUD/i.test(trimmed)) return "AUD";
    if (/GBP/i.test(trimmed)) return "GBP";
    if (/EUR/i.test(trimmed)) return "EUR";
    if (/JPY/i.test(trimmed)) return "JPY";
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
    if (match?.[0] === '£') return "GBP";
    if (match?.[0] === '€') return "EUR";
    if (match?.[0] === '¥') return "JPY";
    return match?.[0] ?? "$";
  }

  function findReviewCountText(): string {
    const selectors = [
      "#acrCustomerReviewText",
      "#acrCustomerReviewLink span",
      '[data-hook="total-review-count"]',
      "#averageCustomerReviews [aria-label]",
      "#acrCustomerReviewLink [aria-label]"
    ];
    for (const selector of selectors) {
      const element = document.querySelector<HTMLElement>(selector);
      const value = `${element?.getAttribute("aria-label") ?? ""} ${element?.innerText ?? ""} ${element?.textContent ?? ""}`.trim();
      if (value) {
        return value;
      }
    }
    return "";
  }

  function findRatingText(): string {
    const selectors = [
      "#acrPopover",
      "#acrPopover span.a-declarative",
      "#averageCustomerReviews .a-icon-alt",
      '[data-hook="rating-out-of-text"]',
      '[data-hook="average-star-rating-text"]'
    ];
    for (const selector of selectors) {
      const element = document.querySelector<HTMLElement>(selector);
      const value = `${element?.getAttribute("title") ?? ""} ${element?.getAttribute("aria-label") ?? ""} ${element?.innerText ?? ""} ${element?.textContent ?? ""}`.trim();
      if (value) {
        return value;
      }
    }
    return "";
  }

  function parseRating(value: string): number | null {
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
  }

  function findEmbeddedAverageCustomerReviews(): { rating: number | null; reviewCount: number | null } | null {
    const html = document.documentElement?.innerHTML ?? "";
    if (!html || !/averageCustomerReviews/i.test(html)) {
      return null;
    }

    const normalized = html
      .replace(/&quot;/g, '"')
      .replace(/&#34;/g, '"')
      .replace(/&amp;/g, "&")
      .replace(/\\"/g, '"')
      .replace(/\\+"/g, '"');
    const blockMatch = normalized.match(/averageCustomerReviews"?\s*:\s*\{[\s\S]{0,1200}?\}/i);
    if (!blockMatch) {
      return null;
    }

    const block = blockMatch[0];
    const reviewCountMatch = block.match(/"reviewCount"\s*:\s*(\d+)/i);
    const valueMatch = block.match(/"value"\s*:\s*([0-9]+(?:\.[0-9]+)?)/i);
    const displayMatch = block.match(/"displayString"\s*:\s*"([0-9]+(?:\.[0-9]+)?)\s+out of 5 stars"/i);

    const reviewCount = reviewCountMatch ? Number(reviewCountMatch[1]) : null;
    const ratingValue = valueMatch?.[1] ?? displayMatch?.[1] ?? null;
    const rating = ratingValue === null ? null : Number(ratingValue);

    if (reviewCount === null && rating === null) {
      return null;
    }

    return {
      rating: Number.isFinite(rating) ? rating : null,
      reviewCount: Number.isFinite(reviewCount) ? reviewCount : null
    };
  }

  function findIceType(titleText: string | null): IceTypeTag | null {
    const structured = findStructuredIceTypeText();
    const inferred = inferIceTypeFromText([titleText, structured, findFeatureBulletsText(), findProductOverviewText()].filter(Boolean).join(" "));
    return inferred;
  }

  function findStructuredIceTypeText(): string {
    const rowSelectors = [
      "#productOverview_feature_div tr",
      "#poExpander tr",
      "#prodDetails tr",
      "#productDetails_techSpec_section_1 tr",
      "#productDetails_detailBullets_sections1 tr",
      "#detailBullets_feature_div li"
    ];
    for (const row of Array.from(document.querySelectorAll<HTMLElement>(rowSelectors.join(", ")))) {
      const rowText = row.innerText?.trim() || row.textContent?.trim() || "";
      if (!/(?:Ice\s*(?:Type|Shape|Form)|Cube\s*Shape|Style)\b/i.test(rowText)) {
        continue;
      }
      const inline = rowText.match(/(?:Ice\s*(?:Type|Shape|Form)|Cube\s*Shape|Style)\s*:?\s*([^\n]+)/i)?.[1];
      if (inline) {
        return inline;
      }
      const cells = Array.from(row.querySelectorAll<HTMLElement>("td, .po-break-word, .a-span9, span"))
        .map((element) => element.innerText?.trim() || element.textContent?.trim() || "")
        .filter(Boolean);
      const candidate = cells.find((text) => !/(?:Ice\s*(?:Type|Shape|Form)|Cube\s*Shape|Style)/i.test(text));
      if (candidate) {
        return candidate;
      }
    }
    return "";
  }

  function findFeatureBulletsText(): string {
    return textFromSelectors(["#feature-bullets", "#featurebullets_feature_div", "#feature-bullets ul"]);
  }

  function findProductOverviewText(): string {
    return textFromSelectors([
      "#productOverview_feature_div",
      "#poExpander",
      "#prodDetails",
      "#productDetails_techSpec_section_1",
      "#productDetails_detailBullets_sections1",
      "#detailBullets_feature_div"
    ]);
  }

  function inferIceTypeFromText(value: string): IceTypeTag | null {
    const text = value.toLowerCase();
    if (!text) {
      return null;
    }
    if (/\bnugget\b|\bpellet\b|\bpebble\b|\bchewable\b/.test(text)) return "nugget";
    if (looksLikeBulletIceMaker(text)) return "bullet";
    if (/\bbullet\b/.test(text)) return "bullet";
    if (/\bclear\b/.test(text)) return "clear";
    if (/\bcrescent\b/.test(text)) return "crescent";
    if (/\bcrushed\b/.test(text)) return "crushed";
    if (/\bcube\b|\bcubed\b/.test(text)) return "cube";
    return "unknown";
  }

  function looksLikeBulletIceMaker(text: string): boolean {
    if (!/\b(?:portable|countertop)\b/.test(text)) {
      return false;
    }
    const fastCycle = /\b(?:in\s*)?(?:5|6|7|8|9|10|11|12|13)\s*(?:-|to)?\s*(?:5|6|7|8|9|10|11|12|13)?\s*(?:minute|minutes|mins?)\b/.test(text);
    if (!fastCycle) {
      return false;
    }
    if (/\b(?:8|9)\s+(?:ice\s+)?cubes?\b/.test(text)) {
      return true;
    }
    return /\bice\s+cubes?\s+ready\b/.test(text);
  }

  function parseReviewCount(value: string): number | null {
    const match = value.replace(/\s+/g, " ").match(/([\d,]+)\s+(?:global\s+)?(?:ratings?|reviews?)\b/i);
    if (!match) {
      return null;
    }
    const parsed = Number(match[1].replace(/,/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function cleanRankText(text: string): string {
    const compact = text.replace(/\s+/g, " ").trim();
    const start = compact.search(/Best Sellers Rank/i);
    const sliced = start >= 0 ? compact.slice(start) : compact;
    const endMarkers = [" ASIN ", " Customer Reviews ", " Date First Available ", " Product Dimensions "];
    const endIndex = endMarkers
      .map((marker) => sliced.indexOf(marker))
      .filter((index) => index > 0)
      .sort((a, b) => a - b)[0];
    return (endIndex ? sliced.slice(0, endIndex) : sliced).trim();
  }

  function cleanCategory(value: string): string {
    return value
      .replace(/\s+/g, " ")
      .replace(/\s+ASIN\b.*$/i, "")
      .replace(/\s+Customer Reviews\b.*$/i, "")
      .replace(/\s+Date First Available\b.*$/i, "")
      .trim();
  }

  function snippetAfter(text: string, needle: string, length: number): string {
    const index = text.toLowerCase().indexOf(needle.toLowerCase());
    return index >= 0 ? text.slice(index, index + length) : "";
  }

  function isSponsoredOrRecommendationElement(element: HTMLElement): boolean {
    const idAndClass = `${element.id} ${element.className ?? ""}`;
    if (/\bsp_|sponsored|adHolder|brand-video|multi-brand|similarities|comparison|recommendations|hero-quick-promo/i.test(idAndClass)) {
      return true;
    }
    return Boolean(
      element.closest(
        [
          '[id*="sp_detail" i]',
          '[id*="sp-"]',
          '[id*="sponsored" i]',
          '[class*="sponsored" i]',
          '[class*="multi-brand" i]',
          '[id*="similarities" i]',
          '[id*="comparison" i]',
          '[id*="recommendations" i]',
          '[data-a-carousel-options]'
        ].join(", ")
      )
    );
  }

  function absolutize(href: string): string | null {
    if (!href) {
      return null;
    }
    try {
      return new URL(href, window.location.origin).toString();
    } catch {
      return href;
    }
  }
}
