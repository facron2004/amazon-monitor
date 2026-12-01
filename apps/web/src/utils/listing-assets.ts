/**
 * Listing-asset chips (A+ content / product video / brand story).
 *
 * The flags are tri-state: `false` means "the detail page was read and the block
 * is absent", `null`/undefined means "not read". Callers render the chips only
 * when a detail read happened, so an unread product never looks like a bare one.
 */
export interface ListingAssetFlags {
  hasAplusContent?: boolean | null;
  hasVideo?: boolean | null;
  hasBrandStory?: boolean | null;
}

export type ListingAssetKey = "aplus" | "video" | "brandStory";

export interface ListingAssetChip {
  key: ListingAssetKey;
  label: string;
  state: "on" | "off";
}

const ASSET_DEFINITIONS: ReadonlyArray<{ key: ListingAssetKey; label: string; field: keyof ListingAssetFlags }> = [
  { key: "aplus", label: "A+ 内容", field: "hasAplusContent" },
  { key: "video", label: "视频", field: "hasVideo" },
  { key: "brandStory", label: "品牌故事", field: "hasBrandStory" }
];

export function listingAssetChips(flags: ListingAssetFlags): ListingAssetChip[] {
  return ASSET_DEFINITIONS.map(({ key, label, field }) => ({
    key,
    label,
    state: flags[field] ? "on" : "off"
  }));
}

/** Compact list for dense rows: only the assets the listing actually has. */
export function presentListingAssetChips(flags: ListingAssetFlags): ListingAssetChip[] {
  return listingAssetChips(flags).filter((chip) => chip.state === "on");
}
