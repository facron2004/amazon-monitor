export type { AmazonSearchCollector, CollectedSearchPage, CollectedSearchPageMeta, CollectionPhaseStats } from "./types.js";
export { PlaywrightAmazonSearchCollector, extractSearchCardsWithScroll } from "./search-collector.js";
export { PlaywrightAmazonBestSellerCollector } from "./bestseller-collector.js";
export { runLimitedConcurrency } from "./concurrency.js";
export { buildBestSellerPageUrl, buildReviewPageUrl, buildSearchUrl } from "./urls.js";
export {
  AmazonSignInWallError,
  AmazonThrottleError,
  assertDetailPageNotBlocked,
  assertResponseNotThrottled,
  isAmazonBlockedText,
  isAmazonBlockedTitle,
  isAmazonMissingPageText,
  isAmazonRobotCheckText,
  isAmazonSignInUrl,
  isAmazonTemporaryErrorText
} from "./page-guards.js";
export {
  MarketplaceRedirectError,
  assertMarketplaceFidelity,
  detectMarketplaceRedirect,
  isMarketplaceRedirectError,
  marketplaceFidelityMode,
  resetMarketplaceFidelityWarnings,
  servedHostOf
} from "./marketplace-fidelity.js";
export {
  setDeliveryZipCode,
  reportBrowserProxyFailure,
  reportBrowserProxySuccess,
  getBrowserProxyUrl
} from "./browser.js";
export { isDeliveryZipInCooldown, markDeliveryZipVerified } from "./context.js";
export { ProxyPool, ProxyPoolExhaustedError } from "./proxy-pool.js";
export { SEARCH_CARD_SELECTOR, extractSearchCards, extractSearchResultMeta } from "./parsers/search-card-parser.js";
export { extractBestSellerCards } from "./parsers/bestseller-card-parser.js";
export { extractProductDetailRanks } from "./parsers/product-detail-parser.js";
export { extractStorePageBrand } from "./parsers/store-brand-parser.js";
export {
  classifyCollectionError,
  computeRetryDelayMs,
  isAmazonBlockError,
  isAmazonReviewBlockError,
  isAmazonThrottleError,
  isOptionalBestSellerPageEnd,
  isRetryableAmazonNetworkError,
  isRobotCheckGatePassed,
  type ClassifiedCollectionError,
  type CollectionErrorCategory,
  type RetryDelayOptions
} from "./retry.js";
export type { DetailFailureKind } from "./detail-failure-breaker.js";
export {
  RequestPacer,
  getCollectorPacerDiagnostics,
  jitteredDelayMs,
  resetSharedCategoryRequestPacer,
  resetSharedDetailRequestPacer,
  resetSharedSearchRequestPacer,
  sharedCategoryRequestPacer,
  sharedDetailRequestPacer,
  sharedSearchRequestPacer
} from "./request-pacer.js";
export {
  PlaywrightAmazonReviewCollector,
  type AmazonReviewCollector,
  type CollectedReviewPage,
  type ReviewCollectTarget
} from "./review-collector.js";
export { REVIEW_CARD_SELECTOR, extractRawReviewCards, mapRawReviewCard } from "./parsers/review-card-parser.js";
export { ReviewRequestPacer, resetSharedReviewRequestPacer, sharedReviewRequestPacer } from "./review-rate-limiter.js";
