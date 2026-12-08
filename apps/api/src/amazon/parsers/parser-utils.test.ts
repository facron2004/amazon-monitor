import { describe, expect, it } from "vitest";
import {
  parsePrice,
  inferCurrency,
  parseInteger,
  parseRating,
  absolutize,
  extractAsin,
  dealPatterns,
  couponPatterns,
  promoMatch,
  parseBoughtInPastMonth,
  normalizeCardBadge,
  reviewCandidate
} from "./parser-utils.js";

// ── parsePrice ────────────────────────────────────────────────────────────

describe("parsePrice", () => {
  describe("US format (dollar symbol, comma thousands, dot decimal)", () => {
    it("parses a standard price with cents", () => {
      expect(parsePrice("$89.99")).toBe(89.99);
    });

    it("parses a price with thousands separator and cents", () => {
      expect(parsePrice("$1,299.99")).toBe(1299.99);
    });

    it("parses a price with thousands separator and no cents", () => {
      expect(parsePrice("$1,299")).toBe(1299);
    });

    it("parses a very small price", () => {
      expect(parsePrice("$0.01")).toBe(0.01);
    });

    it("parses a large price with multiple comma groups", () => {
      expect(parsePrice("$12,345.67")).toBe(12345.67);
    });
  });

  describe("UK format (pound symbol, comma thousands, dot decimal)", () => {
    it("parses a price with thousands and pence", () => {
      expect(parsePrice("£1,299.99")).toBe(1299.99);
    });

    it("parses a price without thousands separator", () => {
      expect(parsePrice("£89.99")).toBe(89.99);
    });
  });

  describe("DE / European format (euro symbol, dot thousands, comma decimal)", () => {
    it("parses a price with dot thousands and comma cents", () => {
      expect(parsePrice("1.299,99 €")).toBe(1299.99);
    });

    it("parses a price with comma decimal only", () => {
      expect(parsePrice("89,99 €")).toBe(89.99);
    });

    it("parses a price with dot thousands and zero cents", () => {
      expect(parsePrice("1.299,00 €")).toBe(1299.0);
    });

    it("parses a price with euro symbol before the number", () => {
      expect(parsePrice("€ 29,99")).toBe(29.99);
    });

    it("parses dot-thousands without fractional cents", () => {
      expect(parsePrice("1.299 €")).toBe(1299);
      expect(parsePrice("€ 1.299")).toBe(1299);
      expect(parsePrice("12.345.678 €")).toBe(12345678);
    });

    it("parses French space-thousands prices", () => {
      expect(parsePrice("1 299 €")).toBe(1299);
      expect(parsePrice("1\u00A0299,99\u00A0€")).toBe(1299.99);
      expect(parsePrice("1\u202F299,50 €")).toBe(1299.5);
    });

    it("keeps small dot-decimal values under 1 without treating them as thousands", () => {
      expect(parsePrice("$0.12")).toBe(0.12);
      expect(parsePrice("$0.123")).toBe(0.12);
    });
  });

  describe("JP format (yen symbol, no decimals)", () => {
    it("parses a price with thousands separator", () => {
      expect(parsePrice("¥1,299")).toBe(1299);
    });

    it("parses full-width yen and 円 suffix prices", () => {
      expect(parsePrice("￥1,299")).toBe(1299);
      expect(parsePrice("12,800円")).toBe(12800);
    });

    it("parses a larger price", () => {
      expect(parsePrice("¥12,800")).toBe(12800);
    });

    it("parses a small price without separator", () => {
      expect(parsePrice("¥299")).toBe(299);
    });
  });

  describe("edge cases", () => {
    it("returns null for an empty string", () => {
      expect(parsePrice("")).toBeNull();
    });

    it("returns null for N/A", () => {
      expect(parsePrice("N/A")).toBeNull();
    });

    it("returns null for FREE", () => {
      expect(parsePrice("FREE")).toBeNull();
    });

    it("returns null for whitespace-only input", () => {
      expect(parsePrice("   ")).toBeNull();
    });

    it("handles non-breaking spaces between number and currency", () => {
      // \u00A0 is a non-breaking space commonly used in European price formatting
      expect(parsePrice("89,99\u00A0€")).toBe(89.99);
    });
  });
});

// ── inferCurrency ─────────────────────────────────────────────────────────

describe("inferCurrency", () => {
  describe("symbol-based detection", () => {
    it("detects USD from dollar sign", () => {
      expect(inferCurrency("$29.99")).toBe("$");
    });

    it("detects GBP from pound sign", () => {
      expect(inferCurrency("£29.99")).toBe("GBP");
    });

    it("detects EUR from euro sign", () => {
      expect(inferCurrency("€ 29,99")).toBe("EUR");
    });

    it("detects JPY from yen sign", () => {
      expect(inferCurrency("¥1,299")).toBe("JPY");
      expect(inferCurrency("￥1,299")).toBe("JPY");
      expect(inferCurrency("1,299円")).toBe("JPY");
    });
  });

  describe("code-based detection", () => {
    it("detects USD from currency code", () => {
      expect(inferCurrency("USD 29.99")).toBe("USD");
    });

    it("detects GBP from currency code", () => {
      expect(inferCurrency("GBP 29.99")).toBe("GBP");
    });

    it("detects EUR from currency code", () => {
      expect(inferCurrency("EUR 29,99")).toBe("EUR");
    });

    it("detects JPY from currency code", () => {
      expect(inferCurrency("JPY 1299")).toBe("JPY");
    });

    it("detects HKD from currency code", () => {
      expect(inferCurrency("HKD 199.00")).toBe("HKD");
    });

    it("detects CAD from currency code", () => {
      expect(inferCurrency("CAD 49.99")).toBe("CAD");
      expect(inferCurrency("CAD49.99")).toBe("CAD");
    });

    it("detects AUD from currency code", () => {
      expect(inferCurrency("AUD 39.99")).toBe("AUD");
    });

    it("does not match currency substrings inside ordinary words", () => {
      expect(inferCurrency("Arcade $5.00")).toBe("$");
    });
  });

  describe("code-based takes priority over symbol-based", () => {
    it("returns USD code even when a dollar sign is also present", () => {
      expect(inferCurrency("USD $29.99")).toBe("USD");
    });
  });

  describe("default fallback", () => {
    it("defaults to $ when no currency indicator is found", () => {
      expect(inferCurrency("")).toBe("$");
    });

    it("defaults to $ for a plain number", () => {
      expect(inferCurrency("29.99")).toBe("$");
    });
  });
});

// ── parseInteger ──────────────────────────────────────────────────────────

// ── inferCurrency: prefixed dollar sites ────────────────────────────────

describe("inferCurrency prefixed dollars", () => {
  it("recognises Canadian, Australian, Singapore, Hong Kong, Mexican and Brazilian dollars", () => {
    expect(inferCurrency("C$45.99")).toBe("CAD");
    expect(inferCurrency("CDN$45.99")).toBe("CAD");
    expect(inferCurrency("A$45.99")).toBe("AUD");
    expect(inferCurrency("AU$45.99")).toBe("AUD");
    expect(inferCurrency("S$48.19")).toBe("SGD");
    expect(inferCurrency("HK$120.00")).toBe("HKD");
    expect(inferCurrency("MX$1,299.00")).toBe("MXN");
    expect(inferCurrency("R$99,90")).toBe("BRL");
  });

  it("keeps plain dollars as the generic symbol", () => {
    expect(inferCurrency("$59.48")).toBe("$");
  });
});

describe("parseInteger", () => {
  describe("US/UK review counts", () => {
    it("parses a comma-separated number", () => {
      expect(parseInteger("12,345")).toBe(12345);
    });

    it("parses a number followed by 'ratings'", () => {
      expect(parseInteger("1,234 ratings")).toBe(1234);
    });

    it("parses a plain small number", () => {
      expect(parseInteger("44")).toBe(44);
    });
  });

  describe("edge cases", () => {
    it("returns null for an empty string", () => {
      expect(parseInteger("")).toBeNull();
    });

    it("returns null for N/A", () => {
      expect(parseInteger("N/A")).toBeNull();
    });

    it("parses a large number with multiple comma groups", () => {
      expect(parseInteger("1,234,567")).toBe(1234567);
    });

    it("parses European dot and space thousands separators", () => {
      expect(parseInteger("1.234")).toBe(1234);
      expect(parseInteger("12.345.678")).toBe(12345678);
      expect(parseInteger("1.234 Bewertungen")).toBe(1234);
      expect(parseInteger("1 234")).toBe(1234);
      expect(parseInteger("1\u00A0234")).toBe(1234);
      expect(parseInteger("1\u202F234 évaluations")).toBe(1234);
    });

    it("does not merge numbers separated by newlines", () => {
      expect(parseInteger("#1\n345 ratings")).toBe(1);
    });
  });
});

// ── parseRating ───────────────────────────────────────────────────────────

describe("parseRating", () => {
  it("extracts rating from 'X out of 5 stars' format (US/UK)", () => {
    expect(parseRating("4.6 out of 5 stars")).toBe(4.6);
  });

  it("extracts the actual rating from Japanese '5つ星のうち4.3' format", () => {
    expect(parseRating("5つ星のうち4.3")).toBe(4.3);
  });

  it("normalizes localized decimal commas", () => {
    expect(parseRating("4,3 von 5 Sternen")).toBe(4.3);
  });

  it("rejects numbers outside the rating scale", () => {
    expect(parseRating("6 stars")).toBeNull();
    expect(parseRating("12,345 reviews")).toBeNull();
  });

  it("extracts decimal rating when it appears first", () => {
    expect(parseRating("4.3つ星")).toBe(4.3);
  });

  it("extracts a bare decimal rating", () => {
    expect(parseRating("4.5")).toBe(4.5);
  });

  it("extracts an integer rating", () => {
    expect(parseRating("5 out of 5 stars")).toBe(5);
  });

  it("returns null for an empty string", () => {
    expect(parseRating("")).toBeNull();
  });

  it("returns null when no digits are present", () => {
    expect(parseRating("No rating available")).toBeNull();
  });
});

// ── absolutize ────────────────────────────────────────────────────────────

describe("absolutize", () => {
  it("resolves a relative /dp/ path against the UK origin", () => {
    expect(absolutize("/dp/B0ABC12345", "https://www.amazon.co.uk")).toBe(
      "https://www.amazon.co.uk/dp/B0ABC12345"
    );
  });

  it("resolves a relative /dp/ path against the DE origin", () => {
    expect(absolutize("/dp/B0ABC12345", "https://www.amazon.de")).toBe(
      "https://www.amazon.de/dp/B0ABC12345"
    );
  });

  it("resolves a relative /gp/product/ path against the JP origin", () => {
    expect(absolutize("/gp/product/B0ABC12345", "https://www.amazon.co.jp")).toBe(
      "https://www.amazon.co.jp/gp/product/B0ABC12345"
    );
  });

  it("returns an already-absolute URL unchanged", () => {
    const url = "https://www.amazon.com/dp/B0ABC12345?ref=sr_1_1";
    expect(absolutize(url, "https://www.amazon.co.uk")).toBe(url);
  });

  it("uses amazon.com as the default origin when none is specified", () => {
    expect(absolutize("/dp/B0ABC12345")).toBe(
      "https://www.amazon.com/dp/B0ABC12345"
    );
  });

  it("preserves query parameters on relative paths", () => {
    expect(absolutize("/dp/B0ABC12345?ref=sr_1_1", "https://www.amazon.com")).toBe(
      "https://www.amazon.com/dp/B0ABC12345?ref=sr_1_1"
    );
  });
});

// ── extractAsin ───────────────────────────────────────────────────────────

describe("extractAsin", () => {
  it("extracts ASIN from a UK /dp/ URL", () => {
    expect(extractAsin("https://www.amazon.co.uk/dp/B0ABCDEF12")).toBe("B0ABCDEF12");
  });

  it("extracts ASIN from a DE /gp/product/ URL", () => {
    expect(extractAsin("https://www.amazon.de/gp/product/B0ABCDEF12")).toBe("B0ABCDEF12");
  });

  it("extracts ASIN from a JP URL with query parameters", () => {
    expect(extractAsin("https://www.amazon.co.jp/dp/B0ABCDEF12?ref=sr_1_1&keywords=test")).toBe(
      "B0ABCDEF12"
    );
  });

  it("extracts ASIN from a US URL", () => {
    expect(extractAsin("https://www.amazon.com/dp/B0ABCDEF12")).toBe("B0ABCDEF12");
  });

  it("uppercases the ASIN", () => {
    expect(extractAsin("https://www.amazon.com/dp/b0abcdef12")).toBe("B0ABCDEF12");
  });

  it("extracts ASIN from a bare /dp/ path", () => {
    expect(extractAsin("/dp/B0ABCDEF12")).toBe("B0ABCDEF12");
  });

  it("returns empty string when no ASIN is present", () => {
    expect(extractAsin("")).toBe("");
  });

  it("returns empty string for a URL without a recognisable ASIN", () => {
    expect(extractAsin("https://www.amazon.com/gp/browse.html")).toBe("");
  });
});

// ── dealPatterns ──────────────────────────────────────────────────────────
//
// 回归覆盖:Amazon Prime Big Deal Days / Early Access 等促销活动标签。
// 这类文本历史上漏抓,导致 Prime Day 期间 snapshot.dealBadge 为 null,
// 进而 buildCategoryActivityEvents 看不到 deal_start / deal_end。

describe("dealPatterns", () => {
  // 用 promoMatch 同样的清洗规则直接命中 candidates。
  function firstHit(text: string): string | null {
    const patterns = dealPatterns();
    const normalized = text.replace(/\s+/g, " ").trim();
    for (const pattern of patterns) {
      const match = normalized.match(pattern);
      if (match) {
        return match[0];
      }
    }
    return null;
  }

  it("matches 'Limited Time Deal'", () => {
    expect(firstHit("Limited Time Deal")).toBe("Limited Time Deal");
  });

  it("matches 'Lightning Deal'", () => {
    expect(firstHit("Lightning Deal")).toBe("Lightning Deal");
  });

  it("matches 'Prime Day Deal' (legacy)", () => {
    expect(firstHit("Prime Day Deal")).toBe("Prime Day Deal");
  });

  it("matches compact and hyphenated Prime Day deal variants", () => {
    expect(firstHit("PrimeDay Deal")).toBe("PrimeDay Deal");
    expect(firstHit("Prime-Day Deal")).toBe("Prime-Day Deal");
    expect(firstHit("Prime Day Deals")).toBe("Prime Day Deals");
  });

  it("matches 'Prime Big Deal Days' (multi-day event)", () => {
    expect(firstHit("Prime Big Deal Days")).toBe("Prime Big Deal Days");
  });

  it("matches 'Prime Big Deal Day' (singular, common in headlines)", () => {
    expect(firstHit("Prime Big Deal Day")).toBe("Prime Big Deal Day");
  });

  it("matches 'Prime Early Access Deal'", () => {
    expect(firstHit("Prime Early Access Deal")).toBe("Prime Early Access Deal");
  });

  it("matches 'Prime Member Exclusive Deal'", () => {
    expect(firstHit("Prime Member Exclusive Deal")).toBe("Prime Member Exclusive Deal");
  });

  it("matches split Prime event badge text", () => {
    expect(promoMatch("Prime\nBig Deal Days", dealPatterns())).toBe("Prime Big Deal Days");
  });

  it("matches 'Black Friday Deal'", () => {
    expect(firstHit("Black Friday Deal")).toBe("Black Friday Deal");
  });

  it("matches 'Cyber Monday Deal'", () => {
    expect(firstHit("Cyber Monday Deal")).toBe("Cyber Monday Deal");
  });

  it("matches 'Deal of the Day'", () => {
    expect(firstHit("Deal of the Day")).toBe("Deal of the Day");
  });

  it("matches a bare 'Deal' badge", () => {
    expect(firstHit("Deal")).toBe("Deal");
  });

  it("returns null for plain product text without deal markers", () => {
    expect(firstHit("This is a great ice maker, 4.6 stars")).toBeNull();
    expect(firstHit("Great deal on this ice maker")).toBeNull();
  });

  it("matches localized DE/FR/ES/IT/JP deal badges", () => {
    expect(firstHit("Befristetes Angebot")).toBe("Befristetes Angebot");
    expect(firstHit("Blitzangebot")).toBe("Blitzangebot");
    expect(firstHit("Offre à durée limitée")).toBe("Offre à durée limitée");
    expect(firstHit("Vente flash")).toBe("Vente flash");
    expect(firstHit("Oferta por tiempo limitado")).toBe("Oferta por tiempo limitado");
    expect(firstHit("Offerta a tempo")).toBe("Offerta a tempo");
    expect(firstHit("特選タイムセール")).toBe("特選タイムセール");
  });
});

// ── couponPatterns ────────────────────────────────────────────────────────
// 回归覆盖:Parser 必须能从详情页/列表页文本里识别 coupon 字符串,否则
// 商品活动跟踪会漏 coupon_start,导致 priceDropTopItems 计数失真。

describe("couponPatterns", () => {
  function firstHit(text: string): string | null {
    const patterns = couponPatterns();
    const normalized = text.replace(/\s+/g, " ").trim();
    for (const pattern of patterns) {
      const match = normalized.match(pattern);
      if (match) {
        return match[0];
      }
    }
    return null;
  }

  it("matches 'Save $5.00 with coupon'", () => {
    expect(firstHit("Save $5.00 with coupon")).toBe("Save $5.00 with coupon");
  });

  it("matches 'Save 10% with coupon'", () => {
    expect(firstHit("Save 10% with coupon")).toBe("Save 10% with coupon");
  });

  it("matches 'Apply 5% coupon'", () => {
    expect(firstHit("Apply 5% coupon")).toBe("Apply 5% coupon");
  });

  it("matches 'Clip coupon'", () => {
    expect(firstHit("Clip coupon")).toBe("Clip coupon");
  });

  it("matches split coupon text", () => {
    expect(promoMatch("Save $5.00\nwith coupon", couponPatterns())).toBe("Save $5.00 with coupon");
  });

  it("matches redeem and with-coupon text", () => {
    expect(firstHit("Redeem 5% coupon")).toBe("Redeem 5% coupon");
    expect(firstHit("with coupon")).toBe("with coupon");
  });

  it("does not treat Prime Day deal text as coupon", () => {
    expect(firstHit("Prime Day Deal")).toBeNull();
    expect(firstHit("Prime Big Deal Days")).toBeNull();
    expect(firstHit("Prime Exclusive Deal")).toBeNull();
  });

  it("returns null for plain product description", () => {
    expect(firstHit("Stainless steel ice maker, 4.5 stars")).toBeNull();
  });

  it("matches localized DE/FR/ES/IT/JP coupon strings", () => {
    expect(firstHit("10 % Coupon anwenden")).toBe("10 % Coupon anwenden");
    expect(firstHit("5,00 € Rabattgutschein")).toBe("5,00 € Rabattgutschein");
    expect(firstHit("Économisez 10 % avec coupon")).toBe("Économisez 10 % avec coupon");
    expect(firstHit("Aplicar cupón de 10 %")).toBe("Aplicar cupón de 10 %");
    expect(firstHit("Risparmia 10% con coupon")).toBe("Risparmia 10% con coupon");
    expect(firstHit("5% OFF クーポンあり")).toBe("5% OFF クーポンあり");
    expect(firstHit("500円OFFクーポン")).toBe("500円OFFクーポン");
  });
});

// ── parseBoughtInPastMonth ──────────────────────────────────────────────────

describe("parseBoughtInPastMonth", () => {
  it("normalises the bucketed social proof line into a count", () => {
    expect(parseBoughtInPastMonth("1K+ bought in past month")).toBe(1000);
    expect(parseBoughtInPastMonth("500+ bought in past month")).toBe(500);
    expect(parseBoughtInPastMonth("10K+ bought in past month")).toBe(10000);
    expect(parseBoughtInPastMonth("2M+ bought in past month")).toBe(2000000);
    // The line is embedded in the card text, not a standalone string.
    expect(parseBoughtInPastMonth("4.5 out of 5 stars 1.2K+ bought in past month")).toBe(1200);
  });

  it("reads the localized variants of the same line", () => {
    expect(parseBoughtInPastMonth("1.000+ Mal im letzten Monat gekauft")).toBe(1000);
    expect(parseBoughtInPastMonth("500+ achetés au cours du mois dernier")).toBe(500);
    expect(parseBoughtInPastMonth("2 k+ comprados en el último mes")).toBe(2000);
    expect(parseBoughtInPastMonth("300+ acquistati nel mese scorso")).toBe(300);
    expect(parseBoughtInPastMonth("過去1か月で1K点購入されました")).toBe(1000);
  });

  it("rejects text without the line and malformed numbers", () => {
    expect(parseBoughtInPastMonth("")).toBeNull();
    expect(parseBoughtInPastMonth("4.5 out of 5 stars 3,169 ratings")).toBeNull();
    expect(parseBoughtInPastMonth("bought in past month")).toBeNull();
  });
});

// ── normalizeCardBadge ──────────────────────────────────────────────────────

describe("normalizeCardBadge", () => {
  it("canonicalises the merchandising badges", () => {
    expect(normalizeCardBadge("Amazon's Choice")).toBe("Amazon's Choice");
    expect(normalizeCardBadge("Amazon\u2019s Choice for ice maker")).toBe("Amazon's Choice");
    expect(normalizeCardBadge("Overall Pick")).toBe("Overall Pick");
    expect(normalizeCardBadge("#1 Best Seller")).toBe("Best Seller");
    expect(normalizeCardBadge("New Release")).toBe("New Release");
  });

  it("ignores promo and unrelated text", () => {
    expect(normalizeCardBadge("Limited time deal")).toBeNull();
    expect(normalizeCardBadge("Save $20.02 with coupon")).toBeNull();
    expect(normalizeCardBadge("Nugget Ice Maker countertop appliance")).toBeNull();
    expect(normalizeCardBadge("")).toBeNull();
  });

  it("canonicalises localized badges across DE/FR/ES/IT/JP", () => {
    expect(normalizeCardBadge("Amazons Tipp")).toBe("Amazon's Choice");
    expect(normalizeCardBadge("Choix d'Amazon")).toBe("Amazon's Choice");
    expect(normalizeCardBadge("Opción Amazon")).toBe("Amazon's Choice");
    expect(normalizeCardBadge("Scelta Amazon")).toBe("Amazon's Choice");
    expect(normalizeCardBadge("Amazon おすすめ")).toBe("Amazon's Choice");
    expect(normalizeCardBadge("Bestseller Nr. 1")).toBe("Best Seller");
    expect(normalizeCardBadge("N° 1 des ventes")).toBe("Best Seller");
    expect(normalizeCardBadge("Más vendido")).toBe("Best Seller");
    expect(normalizeCardBadge("Più venduto")).toBe("Best Seller");
    expect(normalizeCardBadge("ベストセラー1位")).toBe("Best Seller");
  });
});

// ── reviewCandidate ────────────────────────────────────────────────────────

describe("reviewCandidate", () => {
  it("extracts review counts across EN/DE/FR/ES/IT/JP without reading star ratings", () => {
    expect(reviewCandidate("12,221 ratings")).toBe("12,221");
    expect(reviewCandidate("1.234 Sternebeurteilungen")).toBe("1.234");
    expect(reviewCandidate("1 234 évaluations")).toBe("1 234");
    expect(reviewCandidate("1.234 valoraciones")).toBe("1.234");
    expect(reviewCandidate("1.234 voti")).toBe("1.234");
    expect(reviewCandidate("1,234個の評価")).toBe("1,234");
    expect(reviewCandidate("4.5 out of 5 123 ratings")).toBe("123");
    expect(reviewCandidate("4.5 out of 5 stars")).toBe("");
    expect(reviewCandidate("4,5 von 5 Sternen")).toBe("");
    expect(reviewCandidate("5つ星のうち4.5")).toBe("");
  });
});
