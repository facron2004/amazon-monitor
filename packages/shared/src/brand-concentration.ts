/**
 * Brand concentration of a ranking list: how much of the Top N the three biggest
 * brands own (CR3). High CR3 means a few brands dominate the shelf; low CR3 means
 * a fragmented list where a new entrant can still win placements.
 */
export interface BrandConcentrationInput {
  brand: string | null;
  rank: number;
}

export interface BrandConcentrationPoint {
  limit: number;
  /** Share of the Top N held by the three biggest brands (percent), null when empty. */
  cr3: number | null;
  brandCount: number;
}

export function computeBrandConcentration(
  items: readonly BrandConcentrationInput[],
  limits: readonly number[] = [20, 50, 100]
): BrandConcentrationPoint[] {
  return limits.map((limit) => {
    const rows = items.filter((item) => item.rank <= limit && item.brand && item.brand.trim().length > 0);
    const total = rows.length;
    const counts = new Map<string, number>();
    for (const row of rows) {
      const brand = row.brand!.trim().toLowerCase();
      counts.set(brand, (counts.get(brand) ?? 0) + 1);
    }
    const top3 = [...counts.values()].sort((left, right) => right - left).slice(0, 3);
    return {
      limit,
      cr3: total > 0 ? Math.round((top3.reduce((sum, count) => sum + count, 0) / total) * 100) : null,
      brandCount: counts.size
    };
  });
}
