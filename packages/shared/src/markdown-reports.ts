import type { CategoryReportInput, CategorySignalLog, DailyChange, DailyReportInput } from "./types.js";
import { formatNullableMoney } from "./report-formatters.js";
import { classifyBrandQuadrants, findBrandPriceQualityOpportunities } from "./brand-matrix.js";
import { summarizePriceBands, summarizePricePercentiles } from "./price-bands.js";

export function buildCategoryReportMarkdown(input: CategoryReportInput): string {
  const topBrands = input.brandMatrix
    .filter((brand) => brand.productCountTop100 > 0)
    .slice(0, 8)
    .map(
      (brand, index) =>
        `${index + 1}. ${brand.brand}: Top20 ${brand.productCountTop20}, Top50 ${brand.productCountTop50}, Top100 ${brand.productCountTop100}, best #${brand.bestRank ?? "-"}, new ${brand.newEntryCount}, activity ${brand.couponCount + brand.dealCount + brand.priceDownCount}`
          + (typeof brand.avgPrice === "number" ? `, avg ${formatNullableMoney(brand.avgPrice)}` : "")
          + (typeof brand.avgRating === "number" ? `, rating ${brand.avgRating}` : "")
    );
  const opportunities = findBrandPriceQualityOpportunities(input.brandMatrix, input.opportunityThresholds ?? {});
  const quadrants = classifyBrandQuadrants(input.brandMatrix, {
    minProducts: input.opportunityThresholds?.minProducts
  });
  const quadrantText = (stat: { count: number; avgPrice: number | null; avgRating: number | null }): string =>
    stat.count === 0
      ? "0"
      : `${stat.count} 个（均价 ${formatNullableMoney(stat.avgPrice)} · ${stat.avgRating ?? "-"}★）`;
  const quadrantTotal =
    quadrants.highPriceHighRating.length +
    quadrants.highPriceLowRating.length +
    quadrants.lowPriceHighRating.length +
    quadrants.lowPriceLowRating.length;
  const priceBands = summarizePriceBands(input.snapshots.map((snapshot) => snapshot.currentPrice));
  const pricePercentiles = summarizePricePercentiles(input.snapshots.map((snapshot) => snapshot.currentPrice));
  const quadrantLine = quadrantTotal > 0
    ? `- 口碑/价格四象限：高价高口碑 ${quadrantText(quadrants.stats.highPriceHighRating)}、高价低口碑 ${quadrantText(quadrants.stats.highPriceLowRating)}、低价高口碑 ${quadrantText(quadrants.stats.lowPriceHighRating)}、低价低口碑 ${quadrantText(quadrants.stats.lowPriceLowRating)}`
    : "- 口碑/价格四象限：暂无同时具备价格与评分的品牌";
  const opportunityLines = opportunities.length
    ? opportunities.map(
        (item, index) =>
          `${index + 1}. ${item.brand}: ${formatNullableMoney(item.avgPrice)} · ${item.avgRating}★（评论 ${item.avgReviewCount ?? "-"}）`
      )
    : ["- 暂无满足条件的品牌（需价格与评分均有观测，Top100 上榜 ≥3）"];
  const topSignals = input.signals
    .slice(0, 12)
    .map((signal) => `- [${signal.alertLevel}] ${signal.signalType} ${signal.asin ?? signal.brand ?? ""}: ${signal.content}`);
  const topEvents = (input.activityEvents ?? [])
    .slice(0, 12)
    .map(
      (event) =>
        `- [${event.eventLevel}] ${event.eventType} ${event.asin ?? event.brand ?? ""}: ${event.eventSummary} Action: ${event.suggestedAction}`
    );
  const newProducts = input.signals.filter((signal) => signal.signalType === "new_product_breakout");
  const activitySignals = input.signals.filter((signal) => ["price_drop", "new_coupon", "new_deal"].includes(signal.signalType));

  return [
    "# Amazon 类目竞品情报日报",
    "",
    `日期：${input.date}`,
    `类目：${input.category.name}`,
    `站点：${input.category.marketplace}`,
    `抓取范围：Top ${input.category.crawlTopN}`,
    "",
    "## 一、类目概览",
    `- 今日榜单 ASIN：${input.snapshots.length}`,
    ...renderCoverageLine(input.coverage),
    `- 覆盖品牌数：${input.brandMatrix.filter((item) => item.productCountTop100 > 0).length}`,
    `- 榜单异动信号：${input.signals.length}`,
    `- 活动事件：${input.activityEvents?.length ?? 0}`,
    "",
    "## 二、品牌矩阵",
    ...(topBrands.length ? topBrands : ["- 暂无品牌矩阵数据"]),
    "",
    "## 三、竞品异动",
    ...(topSignals.length ? topSignals : ["- 暂无明显异动"]),
    "",
    "## 四、活动事件与策略判断",
    ...(topEvents.length ? topEvents : ["- 暂无活动事件"]),
    "",
    "## 五、新品爆发",
    ...renderCategorySignalLines(newProducts),
    "",
    "## 六、价格与促销",
    ...renderCategorySignalLines(activitySignals),
    "",
    "## 七、促销密度",
    ...renderCategoryPromoDensity(input.promoDensity),
    "",
    "## 八、品牌集中度",
    ...renderBrandConcentration(input.brandConcentration),
    "",
    "## 九、价格/口碑机会位",
    quadrantLine,
    ...opportunityLines,
    "",
    "## 十、价格分布",
    priceBands.length
      ? [priceBands.map((bucket) => `${bucket.label} ${bucket.count} 件`).join(" · ")]
      : ["- 暂无价格观测"],
    pricePercentiles.p50 === null
      ? "- 价格分位：暂无价格观测"
      : `- 价格分位：P25 ${formatNullableMoney(pricePercentiles.p25)} · P50 ${formatNullableMoney(pricePercentiles.p50)} · P75 ${formatNullableMoney(pricePercentiles.p75)}`
  ].join("\n");
}

export function buildDailyReportMarkdown(input: DailyReportInput): string {
  const priceDrops = input.analysis.changes.filter((change) => change.changeType === "price_drop");
  const newCoupons = input.analysis.changes.filter((change) => change.changeType === "new_coupon");
  const rankingChanges = input.analysis.changes.filter((change) =>
    ["entered_top_10", "entered_top_20", "rank_up", "rank_down"].includes(change.changeType)
  );
  const newCompetitors = input.analysis.changes.filter((change) => change.changeType === "new_competitor");
  const adChanges = input.analysis.changes.filter((change) =>
    ["new_sponsored", "sponsored_disappeared"].includes(change.changeType)
  );

  return [
    "# Amazon 关键词竞品监控日报",
    "",
    `日期：${input.date}`,
    `关键词：${input.keyword}`,
    "",
    "## 一、今日重点变化",
    renderChangeList("明显降价", priceDrops),
    renderChangeList("新增 Coupon", newCoupons),
    "",
    "## 二、排名变化",
    renderChangeList("排名异动", rankingChanges),
    "",
    "## 三、新竞品进入",
    renderChangeList("新 ASIN", newCompetitors),
    "",
    "## 四、广告位变化",
    renderChangeList("广告位", adChanges),
    "",
    "## 五、关键词价格带变化",
    `- 样本数：${input.priceBand.count}`,
    `- 最低价：${formatNullableMoney(input.priceBand.minPrice)}`,
    `- 最高价：${formatNullableMoney(input.priceBand.maxPrice)}`,
    `- 均价：${formatNullableMoney(input.priceBand.averagePrice)}`,
    "",
    "",
    "## 六、竞争强度",
    ...renderCompetition(input.competition),
    "## 七、采集异常",
    ...(input.failedKeywords?.length ? input.failedKeywords.map((keyword) => `- ${keyword}`) : ["- 无"])
  ].join("\n");
}

/** Ads/badges/coupons mix of the keyword's SERP, with the 7-day ads trend. */
function renderCompetition(competition: DailyReportInput["competition"]): string[] {
  if (!competition || competition.cardCount <= 0) {
    return ["- 无 SERP 快照"];
  }
  const adsShare = Math.round((competition.sponsoredCount / competition.cardCount) * 100);
  const delta = competition.previousAdsShare === null ? null : adsShare - competition.previousAdsShare;
  const trend = delta === null ? "" : `，较前 7 天 ${competition.previousAdsShare}%（${delta >= 0 ? "+" : ""}${delta}pt）`;
  return [
    `- 广告位：${competition.sponsoredCount}/${competition.cardCount}（${adsShare}%）${trend}`,
    `- 带徽章商品：${competition.badgeCount} 个`,
    `- 带优惠券商品：${competition.couponCount} 个`
  ];
}

/** Coupons / deals / badges as a share of the ranking page. */
function renderCategoryPromoDensity(density: CategoryReportInput["promoDensity"]): string[] {
  if (!density || density.cardCount <= 0) {
    return ["- 无榜单快照"];
  }
  const share = (count: number) => Math.round((count / density.cardCount) * 100);
  return [
    `- 覆盖商品：${density.cardCount} 个`,
    `- 带优惠券：${density.couponCount} 个（${share(density.couponCount)}%）`,
    `- 限时 Deal：${density.dealCount} 个（${share(density.dealCount)}%）`,
    `- 带徽章：${density.badgeCount} 个（${share(density.badgeCount)}%）`
  ];
}

/** CR3 per ranking depth: how much of the Top N the three biggest brands own. */
function renderBrandConcentration(
  points: CategoryReportInput["brandConcentration"]
): string[] {
  if (!points || points.length === 0) {
    return ["- 无榜单快照"];
  }
  return points.map((point) => {
    if (point.cr3 === null) return `- Top${point.limit}：无品牌数据`;
    const delta = point.previousCr3 === null || point.previousCr3 === undefined
      ? ""
      : `，较昨日 ${point.cr3 - point.previousCr3 >= 0 ? "+" : ""}${point.cr3 - point.previousCr3}pt`;
    return `- Top${point.limit}：CR3 ${point.cr3}%（${point.brandCount} 个品牌）${delta}`;
  });
}

/** One coverage line for the overview: collected vs target and the graded quality. */
function renderCoverageLine(coverage: CategoryReportInput["coverage"]): string[] {
  if (!coverage || coverage.target <= 0) return [];
  const ratio = Math.round((coverage.collected / coverage.target) * 100);
  const lines = [`- 数据质量：${coverage.quality}（覆盖 ${coverage.collected}/${coverage.target}，${ratio}%）`];
  if (coverage.quality !== "ok" && coverage.gaps) {
    lines.push(`- 覆盖缺口：${coverage.gaps}`);
  }
  return lines;
}

function renderChangeList(title: string, changes: DailyChange[]): string {
  if (changes.length === 0) {
    return [`### ${title}`, "- 无"].join("\n");
  }
  return [
    `### ${title}`,
    ...changes.slice(0, 8).map((change) => {
      const rankText =
        change.todayRank !== null
          ? `当前排名：第 ${change.todayRank} 名`
          : change.yesterdayRank !== null
            ? `昨日排名：第 ${change.yesterdayRank} 名`
            : "排名：无";
      const priceText =
        change.todayPrice !== null
          ? `当前价格：${formatNullableMoney(change.todayPrice)}`
          : `昨日价格：${formatNullableMoney(change.yesterdayPrice)}`;
      return `- ASIN ${change.asin}：${change.title}，${rankText}，${priceText}`;
    })
  ].join("\n");
}

function renderCategorySignalLines(signals: CategorySignalLog[]): string[] {
  return signals.length ? signals.slice(0, 8).map((signal) => `- ${signal.asin ?? "-"}：${signal.content}`) : ["- 暂无"];
}
