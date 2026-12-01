/**
 * Listing age from the detail page's "date first available".
 *
 * "New" is deliberately conservative: a listing that entered the top ranks within
 * three months is still ramping up, while anything older is an established product
 * even if we first saw it yesterday.
 */
export const NEW_LISTING_MAX_DAYS = 90;

export function listingAgeDays(dateFirstAvailable?: string | null, today: Date = new Date()): number | null {
  if (!dateFirstAvailable) return null;
  const first = Date.parse(`${dateFirstAvailable}T00:00:00.000Z`);
  if (!Number.isFinite(first)) return null;
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const days = Math.round((now - first) / 86_400_000);
  return days >= 0 ? days : null;
}

export function isNewListing(dateFirstAvailable?: string | null, today: Date = new Date()): boolean {
  const days = listingAgeDays(dateFirstAvailable, today);
  return days !== null && days <= NEW_LISTING_MAX_DAYS;
}

/** Human label for the drawer, e.g. "上架时间：2026-11-10（23 天）". */
export function listingAgeLabel(dateFirstAvailable?: string | null, today: Date = new Date()): string | null {
  const days = listingAgeDays(dateFirstAvailable, today);
  if (days === null) return null;
  return `${dateFirstAvailable}（${days} 天）`;
}
