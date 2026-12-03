export function formatMoney(value: number | null | undefined): string {
  return value === null || value === undefined ? "-" : `$${value.toFixed(2)}`;
}

const countFormatter = new Intl.NumberFormat("zh-CN");

export function formatCount(value: number | null | undefined): string {
  return value === null || value === undefined ? "-" : countFormatter.format(value);
}

export function formatSignedCount(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "-";
  }

  const formatted = countFormatter.format(Math.abs(value));
  return value > 0 ? `+${formatted}` : value < 0 ? `-${formatted}` : "0";
}

export function formatPercent(value: number | null | undefined): string {
  return value === null || value === undefined ? "-" : `${(value * 100).toFixed(1)}%`;
}

/**
 * Compact magnitude for Amazon's bucketed "bought in past month" social proof
 * (`1000` → `1K`, `1500000` → `1.5M`). The stored value is the bucket floor, so
 * callers normally render it with a trailing "+".
 */
export function formatCompactCount(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "-";
  }
  const magnitude = (divisor: number, suffix: string) => {
    const scaled = value / divisor;
    const rounded = Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(1);
    return `${rounded}${suffix}`;
  };
  if (value >= 1_000_000) {
    return magnitude(1_000_000, "M");
  }
  if (value >= 1_000) {
    return magnitude(1_000, "K");
  }
  return String(value);
}
