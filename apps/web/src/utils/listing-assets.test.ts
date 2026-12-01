import { describe, expect, it } from "vitest";
import { listingAssetChips, presentListingAssetChips } from "./listing-assets";

describe("listingAssetChips", () => {
  it("keeps one chip per asset with its observed state", () => {
    expect(
      listingAssetChips({ hasAplusContent: true, hasVideo: false, hasBrandStory: true })
    ).toEqual([
      { key: "aplus", label: "A+ 内容", state: "on" },
      { key: "video", label: "视频", state: "off" },
      { key: "brandStory", label: "品牌故事", state: "on" }
    ]);
  });

  it("treats unread flags as absent so the caller can gate on detailCollectedAt", () => {
    expect(listingAssetChips({})).toEqual([
      { key: "aplus", label: "A+ 内容", state: "off" },
      { key: "video", label: "视频", state: "off" },
      { key: "brandStory", label: "品牌故事", state: "off" }
    ]);
    expect(listingAssetChips({ hasAplusContent: null, hasVideo: null, hasBrandStory: null })).toHaveLength(3);
  });

  it("compact variant only keeps the present assets", () => {
    expect(
      presentListingAssetChips({ hasAplusContent: false, hasVideo: true, hasBrandStory: null })
    ).toEqual([{ key: "video", label: "视频", state: "on" }]);
    expect(presentListingAssetChips({ hasAplusContent: false, hasVideo: false, hasBrandStory: false })).toEqual([]);
  });
});
