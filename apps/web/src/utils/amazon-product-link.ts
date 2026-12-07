import { isAllowedAmazonHost, normalizeAmazonMarketplaceHost } from "@amazon-monitor/shared";

export interface AmazonProductLinkInput {
  asin: string;
  marketplace?: string | null;
  productUrl?: string | null;
}

export function amazonProductUrl(input: AmazonProductLinkInput): string | null {
  const asin = input.asin.trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) return null;
  if (input.productUrl?.trim()) {
    // An explicitly stored product URL must be a real Amazon URL: a foreign or
    // malformed value is a data problem, and guessing another destination would
    // silently open the wrong page.
    try {
      const url = new URL(input.productUrl);
      if (url.protocol === "https:" && isAllowedAmazonHost(url.hostname)) return url.toString();
    } catch {
      // handled below
    }
    return null;
  }
  if (!input.marketplace?.trim()) return null;
  try {
    return `https://${normalizeAmazonMarketplaceHost(input.marketplace)}/dp/${asin}`;
  } catch {
    return null;
  }
}

export function openAmazonProduct(input: AmazonProductLinkInput): boolean {
  const url = amazonProductUrl(input);
  if (!url) return false;
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}
