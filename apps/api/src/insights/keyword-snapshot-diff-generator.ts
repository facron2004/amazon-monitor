import type { InsightEvent, KeywordMonitor, SerpSnapshot } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { loadInsightProductLookups, type InsightBuildContext } from "./insight-build-context.js";
import {
  buildSnapshotDiffEvents,
  findExistingSnapshotDiffEvents,
  snapshotDiffEventKey,
  type SnapshotDiffProduct
} from "./snapshot-diff-events.js";

export function generateKeywordSnapshotDiffEvents(
  store: Store,
  keyword: KeywordMonitor,
  date: string,
  snapshots: SerpSnapshot[],
  previousSnapshots: SerpSnapshot[]
): InsightEvent[] {
  const previousByAsin = new Map(previousSnapshots.map((snapshot) => [snapshot.asin, snapshot]));
  const comparableSnapshots = snapshots.filter((snapshot) => previousByAsin.has(snapshot.asin));
  if (comparableSnapshots.length === 0) return [];

  const asins = [...new Set(comparableSnapshots.map((snapshot) => snapshot.asin))];
  const context: InsightBuildContext = {
    date,
    category: null,
    keyword,
    brandByName: new Map(),
    brandTop100ShareChangeByName: new Map(),
    coreCompetitorRising3DaysByAsin: new Set(),
    ...loadInsightProductLookups(store, keyword.orgId, asins)
  };
  const inputs = comparableSnapshots.flatMap((snapshot) => {
    const previous = previousByAsin.get(snapshot.asin)!;
    return buildSnapshotDiffEvents(context, toSnapshotDiffProduct(snapshot), toSnapshotDiffProduct(previous));
  });
  const changedAsins = new Set(inputs.flatMap((input) => input.asin ? [input.asin] : []));
  const matches = findExistingSnapshotDiffEvents(store, keyword.orgId, date, [...changedAsins]);
  const generated = new Map<string, InsightEvent>();

  for (const input of inputs) {
    const key = snapshotDiffEventKey(input);
    if (!key || !input.asin) continue;
    // A duplicate input must see a prior write from this run before choosing an existing event.
    const existing = generated.has(key)
      ? findExistingSnapshotDiffEvents(store, keyword.orgId, date, [input.asin]).get(key)
      : matches.get(key);
    if (existing?.categoryId !== null && existing?.categoryId !== undefined) continue;
    generated.set(key, store.upsertInsightEvent({
      ...input,
      id: existing?.id ?? input.id,
      orgId: keyword.orgId
    }));
  }

  return [...generated.values()];
}

function toSnapshotDiffProduct(snapshot: SerpSnapshot): SnapshotDiffProduct {
  return {
    asin: snapshot.asin,
    title: snapshot.title,
    brand: snapshot.brand,
    imageUrl: snapshot.imageUrl,
    productUrl: snapshot.productUrl,
    rank: snapshot.organicRank ?? snapshot.absoluteRank,
    currentPrice: snapshot.currentPrice,
    rating: snapshot.rating,
    reviewCount: snapshot.reviewCount,
    couponText: snapshot.couponText,
    dealBadge: snapshot.dealBadge
  };
}
