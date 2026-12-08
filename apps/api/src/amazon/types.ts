import type { SerpProductInput } from "@amazon-monitor/shared";
import type { AbortableCollectOptions } from "./abort.js";

/** Results header parsed from the SERP ("1-16 of over 10,000 results"). */
export interface CollectedSearchPageMeta {
  start: number;
  end: number;
  total: number | null;
  perPage: number;
  text: string;
}

export interface CollectedSearchPage {
  pageNo: number;
  products: SerpProductInput[];
  url: string;
  /** Present when the page rendered a parseable results header. */
  meta?: CollectedSearchPageMeta | null;
}

export interface AmazonSearchCollector {
  collect(keyword: import("@amazon-monitor/shared").KeywordMonitor, date: string, options?: AbortableCollectOptions): Promise<CollectedSearchPage[]>;
}

/** Per-job phase measurement reported by the collectors for the task log. */
export interface CollectionPhaseStats {
  pageCount: number;
  cardCount: number;
  detailCount: number;
  listMs: number;
  detailMs: number;
  detailBreakerTripped?: boolean;
  zipVerified?: boolean;
  proxyUsed?: string | null;
}
