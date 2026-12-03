interface CurrencyProfile {
  currency: string;
  locale: string;
}

const CURRENCY_PROFILES: Record<string, CurrencyProfile> = {
  US: { currency: "USD", locale: "en-US" },
  // en-US renders CAD/AUD as "CA$"/"A$"; en-CA/en-AU would only print "$" and
  // make a Canadian price indistinguishable from a US one.
  CA: { currency: "CAD", locale: "en-US" },
  UK: { currency: "GBP", locale: "en-GB" },
  DE: { currency: "EUR", locale: "de-DE" },
  FR: { currency: "EUR", locale: "fr-FR" },
  IT: { currency: "EUR", locale: "it-IT" },
  ES: { currency: "EUR", locale: "es-ES" },
  JP: { currency: "JPY", locale: "ja-JP" },
  AU: { currency: "AUD", locale: "en-US" }
};

export function normalizeMarketplaceCode(marketplace: string): keyof typeof CURRENCY_PROFILES | null {
  const value = marketplace.trim().toUpperCase();
  // Longest suffixes first: amazon.com.au must not be read as amazon.com.
  if (value.includes("AMAZON.COM.AU")) return "AU";
  if (value.includes("AMAZON.CO.UK")) return "UK";
  if (value.includes("AMAZON.CO.JP")) return "JP";
  if (value.includes("AMAZON.CA")) return "CA";
  if (value.includes("AMAZON.DE")) return "DE";
  if (value.includes("AMAZON.FR")) return "FR";
  if (value.includes("AMAZON.IT")) return "IT";
  if (value.includes("AMAZON.ES")) return "ES";
  if (value.includes("AMAZON.COM")) return "US";
  if (value === "US") return "US";
  if (value === "CA") return "CA";
  if (value === "UK" || value === "GB") return "UK";
  if (value === "DE") return "DE";
  if (value === "FR") return "FR";
  if (value === "IT") return "IT";
  if (value === "ES") return "ES";
  if (value === "JP") return "JP";
  if (value === "AU") return "AU";
  return null;
}

/**
 * Money for a row that knows its marketplace, e.g. `CA$1,234.50` on amazon.ca or
 * `1.234,50 €` on amazon.de. Falls back to the US profile when the marketplace is
 * unknown so legacy rows still render.
 */
export function formatMoneyForMarketplace(
  value: number | null | undefined,
  marketplace: string | null | undefined
): string {
  if (value === null || value === undefined) return "-";
  return formatMarketplaceMoney(value, marketplace?.trim() || "amazon.com");
}

const currencyFormatters = new Map<string, Intl.NumberFormat>();
const plainAmountFormatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function formatMarketplaceMoney(value: number | null, marketplace: string): string {
  if (value === null) return "--";
  const code = normalizeMarketplaceCode(marketplace);
  if (!code) return `${marketplace} ${formatPlainAmount(value)}`;
  const profile = CURRENCY_PROFILES[code];
  // Keyed by marketplace code, not currency: EUR formats differently in de/fr/it/es.
  let formatter = currencyFormatters.get(code);
  if (!formatter) {
    formatter = new Intl.NumberFormat(profile.locale, {
      style: "currency",
      currency: profile.currency,
      maximumFractionDigits: profile.currency === "JPY" ? 0 : 2
    });
    currencyFormatters.set(code, formatter);
  }
  return formatter.format(value);
}

function formatPlainAmount(value: number): string {
  return plainAmountFormatter.format(value);
}

/** Signed money (deltas), formatted for the marketplace: `+CA$1.00`, `-1,00 €`. */
export function formatSignedMoneyForMarketplace(
  value: number | null | undefined,
  marketplace: string | null | undefined
): string {
  if (value === null || value === undefined) return "-";
  if (value === 0) return formatMoneyForMarketplace(0, marketplace);
  const magnitude = formatMoneyForMarketplace(Math.abs(value), marketplace);
  return value > 0 ? `+${magnitude}` : `-${magnitude}`;
}
