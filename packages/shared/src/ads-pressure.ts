/**
 * Ads-pressure signal for a keyword SERP.
 *
 * When paid placements take materially more of the page than they did over the
 * previous week, organic visibility is being squeezed — worth an action-center
 * event instead of only a report line. The threshold is a hard 15 percentage
 * points to keep ordinary day-to-day ad rotation out of the event stream.
 */
export interface AdsPressureInput {
  cardCount: number;
  sponsoredCount: number;
  previousAdsShare: number | null;
  thresholdPoints?: number;
  /**
   * Ads share of the most recent days, oldest first, including today
   * (up to the last 3). Used to escalate a sustained rise to P1.
   */
  recentShares?: number[];
}

export interface AdsPressureEvidence {
  adsShare: number;
  deltaPoints: number;
  /** True when the last three days all moved up — escalate the event level. */
  escalating: boolean;
  evidenceItems: string[];
  suggestedAction: string;
}

export function adsPressureEvidence(input: AdsPressureInput): AdsPressureEvidence | null {
  if (input.cardCount <= 0 || input.previousAdsShare === null) return null;
  const adsShare = Math.round((input.sponsoredCount / input.cardCount) * 100);
  const deltaPoints = adsShare - input.previousAdsShare;
  const threshold = input.thresholdPoints ?? 15;
  if (deltaPoints < threshold) return null;
  const shares = (input.recentShares ?? []).slice(-3);
  const escalating = shares.length === 3 && shares[0] < shares[1] && shares[1] < shares[2];
  return {
    adsShare,
    deltaPoints,
    escalating,
    evidenceItems: [
      `广告位占比 ${adsShare}%（${input.sponsoredCount}/${input.cardCount}）`,
      `前 7 天广告占比 ${input.previousAdsShare}%，上升 ${deltaPoints}pt`,
      ...(escalating ? [`广告占比连续 3 天上升：${shares.join("% → ")}%`] : [])
    ],
    suggestedAction: "自然位被广告挤压：复核该关键词的出价与 listing 转化，评估是否加投广告或调整价格/优惠策略。"
  };
}
