import { describe, expect, it } from "vitest";
import { adsPressureEvidence } from "./ads-pressure.js";

describe("adsPressureEvidence", () => {
  it("reports a rise of at least 15 points", () => {
    const evidence = adsPressureEvidence({ cardCount: 16, sponsoredCount: 8, previousAdsShare: 30 });
    expect(evidence?.adsShare).toBe(50);
    expect(evidence?.deltaPoints).toBe(20);
    expect(evidence?.evidenceItems[1]).toContain("30%");
    expect(evidence?.suggestedAction).toContain("自然位被广告挤压");
  });

  it("ignores ordinary rotation and missing history", () => {
    expect(adsPressureEvidence({ cardCount: 16, sponsoredCount: 8, previousAdsShare: 40 })).toBeNull();
    expect(adsPressureEvidence({ cardCount: 16, sponsoredCount: 8, previousAdsShare: null })).toBeNull();
    expect(adsPressureEvidence({ cardCount: 0, sponsoredCount: 0, previousAdsShare: 10 })).toBeNull();
  });

  it("honours a custom threshold", () => {
    expect(adsPressureEvidence({ cardCount: 10, sponsoredCount: 4, previousAdsShare: 30, thresholdPoints: 5 })).not.toBeNull();
  });
});

describe("adsPressureEvidence escalation", () => {
  it("escalates when the last three days all rise", () => {
    const evidence = adsPressureEvidence({
      cardCount: 4,
      sponsoredCount: 3,
      previousAdsShare: 25,
      recentShares: [25, 50, 75]
    });
    expect(evidence?.escalating).toBe(true);
    expect(evidence?.evidenceItems.join(" ")).toContain("连续 3 天上升");
  });

  it("does not escalate for a flat or mixed trend", () => {
    expect(adsPressureEvidence({ cardCount: 4, sponsoredCount: 3, previousAdsShare: 25, recentShares: [50, 50, 75] })?.escalating).toBe(false);
    expect(adsPressureEvidence({ cardCount: 4, sponsoredCount: 3, previousAdsShare: 25, recentShares: [50, 75] })?.escalating).toBe(false);
  });
});
