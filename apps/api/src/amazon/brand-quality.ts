const GENERIC_BRAND_TOKENS = new Set([
  "ice",
  "maker",
  "makers",
  "machine",
  "machines",
  "countertop",
  "portable",
  "commercial",
  "nugget",
  "bullet",
  "clear",
  "mini",
  "small",
  "electric",
  "automatic",
  "cube",
  "cubed",
  "crescent",
  "crushed",
  "pellet",
  "pebble",
  "chewable",
  "soft",
  "generic",
  "unbranded",
  "unknown",
  "none",
  "null",
  "unbekannt",
  "markenlos",
  "générique",
  "generique",
  "inconnu",
  "genérico",
  "generico",
  "desconocido",
  "sconosciuto",
  "brand",
  "marke",
  "marque",
  "marca",
  "marchio",
  "ノーブランド",
  "ブランドなし",
  "不明"
]);

const WEAK_BRAND_PHRASES = new Set([
  "n/a",
  "na",
  "no brand",
  "non-branded",
  "not applicable",
  "ohne marke",
  "sans marque",
  "sin marca",
  "senza marca",
  "amazon",
  "amazon.com",
  "amazon.de",
  "amazon.fr",
  "amazon.es",
  "amazon.it",
  "amazon.co.uk",
  "amazon.co.jp",
  "amazon.ca",
  "amazon.com.au",
  "shop",
  "store",
  "storefront",
  "robot check",
  "bot check",
  "amazon sign-in",
  "amazon sign in",
  "sign-in",
  "sign in",
  "page not found",
  "sorry! something went wrong",
  "sorry something went wrong",
  "something went wrong"
]);

export function hasWeakBrandValue(brandValue: string | null | undefined, title: string): boolean {
  const normalizedRaw = (brandValue ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!normalizedRaw || WEAK_BRAND_PHRASES.has(normalizedRaw)) {
    return true;
  }

  const normalizedTokens = normalizeBrandTokens(brandValue);
  if (normalizedTokens.length === 0) {
    return true;
  }

  if (normalizedTokens.every((token) => GENERIC_BRAND_TOKENS.has(token))) {
    return true;
  }

  const titleFirstWord = title.trim().split(/\s+/)[0]?.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  return Boolean(
    titleFirstWord &&
      normalizedTokens.length === 1 &&
      normalizedTokens[0] === titleFirstWord &&
      GENERIC_BRAND_TOKENS.has(normalizedTokens[0])
  );
}

function normalizeBrandTokens(brandValue: string | null | undefined): string[] {
  return (brandValue ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}
