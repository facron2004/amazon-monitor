import type {
  AsinWatchState,
  BrandMatrixSnapshot,
  CategoryMonitor,
  CompetitorPoolItem,
  KeywordMonitor
} from "@amazon-monitor/shared";
import type { Store } from "../store.js";

export interface InsightBuildContext {
  date: string;
  category: CategoryMonitor | null;
  keyword: Pick<KeywordMonitor, "id" | "keyword" | "marketplace"> | null;
  brandByName: Map<string, BrandMatrixSnapshot>;
  brandTop100ShareChangeByName: Map<string, number>;
  coreCompetitorRising3DaysByAsin: Set<string>;
  competitorsByAsin: Map<string, CompetitorPoolItem>;
  watchByAsin: Map<string, AsinWatchState>;
}

export interface CategoryInsightBuildContext extends InsightBuildContext {
  category: CategoryMonitor;
  keyword: null;
  medianReviewChange: number | null;
}

export function loadInsightProductLookups(
  store: Store,
  orgId: number,
  asins?: readonly string[]
): Pick<InsightBuildContext, "competitorsByAsin" | "watchByAsin"> {
  const competitors = store.listCompetitors({ orgId, asins });
  const watchStates = store.listAsinWatchStates(orgId, asins);
  return {
    competitorsByAsin: new Map(competitors.map((item) => [item.asin, item])),
    watchByAsin: new Map(watchStates.map((item) => [item.asin, item]))
  };
}
