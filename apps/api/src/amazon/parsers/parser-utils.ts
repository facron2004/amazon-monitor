/**
 * Canonical shared helper functions for Amazon parsers.
 *
 * These pure functions are the single source of truth for logic that is
 * duplicated across search-card-parser, bestseller-card-parser, and
 * product-detail-parser.
 *
 * Because Playwright's page.evaluate() serializes the function it receives,
 * the parser files cannot import these at runtime inside evaluate(). Instead
 * each parser keeps an inlined copy and references this module in a comment:
 *   // Shared logic from parser-utils.ts (inlined for page.evaluate)
 *
 * Any non-evaluate code (tests, transform pipelines, etc.) should import
 * directly from this module to avoid drift.
 */

// ── Coupon & deal regex patterns ────────────────────────────────────────

export function couponPatterns(): RegExp[] {
  return [
    // Standard coupon patterns (EN + EU/JP)
    /\bSave\s+(?:an?\s+)?(?:[$\u20AC\u00A3\u00A5\uFFE5]\s*[\d.,]+|[\d.,]+\s*[\u20AC\u00A3\u00A5\uFFE5]|(?:HKD|CAD|AUD|USD)\s*[\d.,]+|[\d.,]+\s*%)\s+with\s+coupon\b/i,
    /\b(?:Apply|Clip|Redeem|Use)\s+(?:an?\s+)?(?:[$\u20AC\u00A3\u00A5\uFFE5]\s*[\d.,]+|[\d.,]+\s*[\u20AC\u00A3\u00A5\uFFE5]|(?:HKD|CAD|AUD|USD)\s*[\d.,]+|[\d.,]+\s*%)?\s*coupon\b/i,
    // DE (keep before generic "% coupon" fallback so "10 % Coupon anwenden" captures the verb)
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
}

export function dealPatterns(): RegExp[] {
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
}

// ── Price & number parsing ──────────────────────────────────────────────

export function parsePrice(value: string): number | null {
  // Strip currency symbols and whitespace to get a clean numeric string.
  const cleaned = value
    .replace(/[$\u20AC\u00A3\u00A5\uFFE5\u5186]/g, "")
    .replace(/[\s\u00A0\u202F]/g, "");
  let token = cleaned.match(/\d[\d.,]*/)?.[0] ?? "";
  if (!token) return null;

  const lastDot = token.lastIndexOf(".");
  const lastComma = token.lastIndexOf(",");

  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) {
      // European format: dot = thousands, comma = decimal (e.g. "1.299,99")
      token = token.replace(/\./g, "").replace(",", ".");
    } else {
      // US format: comma = thousands, dot = decimal (e.g. "1,299.99")
      token = token.replace(/,/g, "");
    }
  } else if (lastComma !== -1) {
    // Only commas present — determine if decimal or thousands separator.
    if (/,\d{1,2}$/.test(token)) {
      // Comma followed by 1-2 digits at end → European decimal (e.g. "29,99")
      token = token.replace(",", ".");
    } else {
      // Otherwise treat as US/JP thousands separator (e.g. "1,299")
      token = token.replace(/,/g, "");
    }
  } else if (lastDot !== -1) {
    // Only dots present — treat 3-digit groups as European thousands (e.g. "1.299" or "1.234.567")
    if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(token)) {
      token = token.replace(/\./g, "");
    }
  }

  const match = token.match(/([0-9]+(?:\.[0-9]{1,2})?)/);
  return match ? Number(match[1]) : null;
}

export function inferCurrency(value: string): string {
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
}

export function parseRating(value: string): number | null {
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

export function parseInteger(value: string): number | null {
  const match = value.match(/(\d{1,3}(?:[.,， \t\u00A0\u202F]\d{3})+(?!\d)|\d+)/);
  if (!match) return null;
  return Number(match[1].replace(/[.,， \t\u00A0\u202F]/g, ""));
}

// ── Merchandising badge & social proof ──────────────────────────────────

/**
 * Patterns for Amazon's "bought in past month" social-proof line across the
 * marketplaces this project supports (en/de/fr/es/it/ja).
 *
 * Amazon renders a bucketed lower bound ("1K+", "500+", "2M+"), so the parsed
 * value is an estimate, not an exact unit count — it is still the only public
 * sales-velocity signal a keyword page exposes.
 */
export function boughtInPastMonthPatterns(): RegExp[] {
  return [
    /\b([\d.,]+)\s*(k|m)?\+?\s*(?:bought|purchased)\s+in\s+past\s+month\b/i,
    /\b([\d.,]+)\s*(k|m)?\+?\s*mal\s+im\s+letzten\s+monat\s+gekauft\b/i,
    /\b([\d.,]+)\s*(k|m)?\+?\s*achet[ée]s?\s+au\s+cours\s+du\s+mois\s+dernier\b/i,
    /\b([\d.,]+)\s*(k|m)?\+?\s*comprados?\s+en\s+el\s+[úu]ltimo\s+mes\b/i,
    /\b([\d.,]+)\s*(k|m)?\+?\s*acquistati\s+nel\s+mese\s+scorso\b/i,
    /過去\s*1\s*か月で\s*([\d.,]+)\s*(k|m)?\s*(?:点|個)?購入/i
  ];
}

/**
 * Parse "1K+ bought in past month" into a count (1000). Returns `null` when the
 * text carries no such line.
 */
export function parseBoughtInPastMonth(value: string): number | null {
  const text = normalizeSpace(value);
  if (!text) {
    return null;
  }
  let match: RegExpMatchArray | undefined;
  for (const pattern of boughtInPastMonthPatterns()) {
    match = text.match(pattern) ?? undefined;
    if (match) break;
  }
  const rawNumber = match?.[1]?.trim();
  if (!rawNumber) {
    return null;
  }
  const unit = (match?.[2] ?? "").toLowerCase();
  // "1,5k" (decimal) vs "1.000" (thousands) — only the k/m suffix form carries
  // a decimal separator, so the separator handling depends on it.
  const base = unit ? Number(rawNumber.replace(/,/g, ".")) : Number(rawNumber.replace(/[.,]/g, ""));
  if (!Number.isFinite(base) || base < 0) {
    return null;
  }
  const multiplier = unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1;
  return Math.round(base * multiplier);
}

/**
 * Canonical merchandising badge text. Amazon's Choice and Overall Pick are
 * unambiguous; the "Best Seller" badge is only accepted from a badge element
 * (callers pass badge-scoped text), because product titles often contain the
 * words "best seller".
 */
export function normalizeCardBadge(value: string): string | null {
  const text = normalizeSpace(value);
  if (!text || text.length > 80) {
    return null;
  }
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
}

// ── Promo text processing ───────────────────────────────────────────────

export function cleanPromoText(value: string): string | null {
  const text = value.replace(/\s+/g, " ").replace(/(?:\bDetails\b|\bD[ée]tails\b|\bDetalles\b|\bDettagli\b|詳細).*$/i, "").trim();
  return text && text.length <= 90 ? text : null;
}

export function promoMatch(value: string, patterns: RegExp[]): string | null {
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

// ── URL & ASIN helpers ──────────────────────────────────────────────────

export function extractAsin(value: string): string {
  const match =
    value.match(/(?:dp|gp\/product)\/([A-Z0-9]{10})/i) ??
    value.match(/\b([A-Z0-9]{10})\b/i);
  return match?.[1]?.toUpperCase() ?? "";
}

/**
 * Resolve a potentially relative URL against an origin.
 * Inside page.evaluate the origin comes from window.location.origin;
 * outside the browser an explicit origin can be supplied.
 */
export function absolutize(href: string, origin: string = "https://www.amazon.com"): string {
  try {
    return new URL(href, origin).toString();
  } catch {
    return href;
  }
}

// ── Array helpers ───────────────────────────────────────────────────────

export function uniqueElements<T>(elements: T[]): T[] {
  return Array.from(new Set(elements));
}

// ── String normalization ────────────────────────────────────────────────

export function normalizeSpace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

// ── Review text helpers ─────────────────────────────────────────────────

export function reviewCandidate(value: string): string {
  const stripped = normalizeSpace(value)
    .replace(/\d+(?:[.,]\d+)?\s*(?:out of|von|sur|de|su)\s*5(?:\s*(?:stars?|sterne[n]?|étoiles?|estrellas?|stelle))?/gi, " ")
    .replace(/5\s*(?:つ星|星)\s*のうち\s*\d+(?:[.,]\d+)?/g, " ");
  const text = normalizeSpace(stripped);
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
}

export function findReviewText(root: HTMLElement): string {
  const candidates: string[] = [];
  const reviewLabelPattern = /\b(?:ratings?|reviews?|sternebeurteilungen?|bewertungen?|kundenbewertungen?|rezensionen?|[ée]valuations?|commentaires?(?:\s+client)?|avis|valoraciones?|calificaciones?|opiniones?|voti|valutazioni|recensioni)\b|(?:個の評価|件の評価|件のカスタマーレビュー|件のレビュー|評価|レビュー)/i;
  const reviewElements = uniqueElements(
    Array.from(
      root.querySelectorAll<HTMLElement>(
        'a[href*="customerReviews"], a[href*="product-reviews"], a[href*="#customerReviews"], a[href*="cm_cr"], [aria-label*="rating" i], [aria-label*="review" i], [aria-label*="Bewertung" i], [aria-label*="Beurteilung" i], [aria-label*="Rezension" i], [aria-label*="évaluation" i], [aria-label*="commentaire" i], [aria-label*="valoraci" i], [aria-label*="calificaci" i], [aria-label*="opini" i], [aria-label*="recension" i], [aria-label*="valutazion" i], [aria-label*="voti" i], [aria-label*="評価"], [aria-label*="レビュー"], [title*="rating" i], [title*="review" i], [title*="Bewertung" i], [title*="Beurteilung" i], [title*="評価"]'
      )
    )
  );

  for (const element of reviewElements) {
    const ariaLabel = element.getAttribute("aria-label") ?? "";
    const title = element.getAttribute("title") ?? "";
    const text = `${ariaLabel} ${title} ${element.innerText ?? ""} ${element.textContent ?? ""}`;
    if (!reviewLabelPattern.test(text)) {
      continue;
    }
    candidates.push(ariaLabel, title, element.innerText ?? "", element.textContent ?? "");
  }

  for (const candidate of candidates) {
    const value = reviewCandidate(candidate);
    if (value) return value;
  }

  const lines = root.innerText.split("\n").map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    const value = reviewCandidate(line);
    if (value && reviewLabelPattern.test(line)) return value;
  }

  return "";
}
