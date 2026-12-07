import type { CollectionFreshness } from "@amazon-monitor/shared";

export function isConfiguredFreshness(item: CollectionFreshness | null | undefined): boolean {
  // Older API responses do not carry the flag; keeping them visible is safer than
  // hiding real evidence during a rolling frontend/backend upgrade.
  return item?.configured !== false;
}
