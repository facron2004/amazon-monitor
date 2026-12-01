/**
 * Lightweight theme extraction for collected reviews (own products and competitors).
 *
 * The collection stores raw review text; the drawer wants a one-line read of what
 * buyers keep complaining about. A keyword lexicon is deliberate here: it is
 * explainable to operators (no black box), works offline, and every count can be
 * traced back to the listed samples. Themes are additive — one review may mention
 * several.
 */
export interface ReviewThemeSample {
  title?: string | null;
  body?: string | null;
  rating: number;
}

export interface ReviewTheme {
  key: string;
  label: string;
  /** Reviews that mention the theme. */
  count: number;
  /** How many of those are 1–2 star reviews. */
  negativeCount: number;
}

interface ThemeDefinition {
  key: string;
  label: string;
  patterns: RegExp[];
}

const THEMES: ThemeDefinition[] = [
  { key: "leak", label: "漏水", patterns: [/\bleak(s|ed|ing)?\b/i, /漏/] },
  { key: "noise", label: "噪音", patterns: [/\bnois(e|es|y|ier|iest)?\b/i, /\bloud(er|est)?\b/i, /噪音/, /太吵/, /声音(?:很|也|太|比较|有点)?大/] },
  {
    key: "cooling",
    label: "制冷/结冰",
    patterns: [/not cold/i, /doesn'?t (cool|freeze)/i, /stopped freezing/i, /不制冷/, /不结冰/, /融化/]
  },
  {
    key: "durability",
    label: "故障/耐用性",
    patterns: [/stopped working/i, /\bbroke(n)?\b/i, /\bfail(ed|s|ure)?\b/i, /坏了/, /故障/, /用不久/]
  },
  { key: "ice_quality", label: "出冰质量", patterns: [/mushy/i, /ice quality/i, /wet ice/i, /冰太/, /出冰/] },
  { key: "size", label: "尺寸/容量", patterns: [/too (big|large|small|tall)/i, /\bsize\b/i, /容量/, /(?:有点|偏|太|很|比较)(?:大|小)/] },
  { key: "clean", label: "清洁/卫生", patterns: [/mou?ld/i, /\bclean(s|ing)?\b/i, /霉/, /清洁/] },
  {
    key: "shipping",
    label: "到货/包装",
    patterns: [/arrived (broken|damaged|dented)/i, /\bshipping\b/i, /包装/, /破损/, /到货/]
  },
  {
    key: "service",
    label: "客服/售后",
    patterns: [/customer service/i, /warranty/i, /\bsupport\b/i, /客服/, /售后/]
  }
];

/** Theme keys mentioned by one review (empty when it mentions none). */
export function reviewThemeKeysFor(sample: ReviewThemeSample): string[] {
  const text = `${sample.title ?? ""} ${sample.body ?? ""}`;
  if (!text.trim()) return [];
  return THEMES.filter((theme) => theme.patterns.some((pattern) => pattern.test(text))).map((theme) => theme.key);
}

/** Whether a review mentions the given theme (used by the drawer filter). */
export function matchesReviewTheme(sample: ReviewThemeSample, themeKey: string | null): boolean {
  if (!themeKey) return true;
  return reviewThemeKeysFor(sample).includes(themeKey);
}

export function buildReviewThemes(
  samples: readonly ReviewThemeSample[],
  options: { limit?: number } = {}
): ReviewTheme[] {
  const limit = Math.max(1, options.limit ?? 3);
  const counts = new Map<string, { count: number; negativeCount: number }>();

  for (const sample of samples) {
    const text = `${sample.title ?? ""} ${sample.body ?? ""}`;
    if (!text.trim()) continue;
    const negative = sample.rating <= 2;
    for (const theme of THEMES) {
      if (!theme.patterns.some((pattern) => pattern.test(text))) continue;
      const entry = counts.get(theme.key) ?? { count: 0, negativeCount: 0 };
      entry.count += 1;
      if (negative) entry.negativeCount += 1;
      counts.set(theme.key, entry);
    }
  }

  return [...counts.entries()]
    .map(([key, value]) => ({
      key,
      label: THEMES.find((theme) => theme.key === key)?.label ?? key,
      count: value.count,
      negativeCount: value.negativeCount
    }))
    .sort((left, right) => right.count - left.count || right.negativeCount - left.negativeCount || left.key.localeCompare(right.key))
    .slice(0, limit);
}

export interface ReviewThemeComparison {
  theme: string;
  label: string;
  ownCount: number;
  competitorCount: number;
}

export interface ReviewThemeComparisonResult {
  /** Themes the competitor's reviewers complain about more than ours. */
  gaps: ReviewThemeComparison[];
  /** Themes our reviewers complain about more than the competitor's. */
  advantages: ReviewThemeComparison[];
}

/**
 * Compare complaint themes between our reviews and a competitor's.
 *
 * Only meaningful differences are reported (at least two mentions on the winning
 * side), so a single stray review does not become a "gap".
 */
export function compareReviewThemes(
  own: readonly ReviewTheme[],
  competitor: readonly ReviewTheme[],
  options: { limit?: number; minCount?: number } = {}
): ReviewThemeComparisonResult {
  const limit = Math.max(1, options.limit ?? 3);
  const minCount = Math.max(1, options.minCount ?? 2);
  const ownByKey = new Map(own.map((theme) => [theme.key, theme]));
  const competitorByKey = new Map(competitor.map((theme) => [theme.key, theme]));
  const keys = new Set([...ownByKey.keys(), ...competitorByKey.keys()]);

  const gaps: ReviewThemeComparison[] = [];
  const advantages: ReviewThemeComparison[] = [];
  for (const key of keys) {
    const ownTheme = ownByKey.get(key);
    const competitorTheme = competitorByKey.get(key);
    const comparison: ReviewThemeComparison = {
      theme: key,
      label: competitorTheme?.label ?? ownTheme?.label ?? key,
      ownCount: ownTheme?.count ?? 0,
      competitorCount: competitorTheme?.count ?? 0
    };
    if (comparison.competitorCount >= minCount && comparison.competitorCount > comparison.ownCount) {
      gaps.push(comparison);
    } else if (comparison.ownCount >= minCount && comparison.ownCount > comparison.competitorCount) {
      advantages.push(comparison);
    }
  }

  const byDifference = (left: ReviewThemeComparison, right: ReviewThemeComparison) =>
    Math.abs(right.competitorCount - right.ownCount) - Math.abs(left.competitorCount - left.ownCount)
    || right.competitorCount - left.competitorCount;
  return {
    gaps: gaps.sort(byDifference).slice(0, limit),
    advantages: advantages.sort(byDifference).slice(0, limit)
  };
}
