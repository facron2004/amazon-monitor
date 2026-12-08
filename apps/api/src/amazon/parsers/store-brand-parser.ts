export function extractStorePageBrand(): string | null {
  const blockedPagePattern =
    /(?:robot\s*check|bot\s*check|type\s+the\s+characters|enter\s+the\s+characters|sorry[,!]?\s*(?:something\s+went\s+wrong|we\s+just\s+need\s+to\s+make\s+sure)|something\s+went\s+wrong|page\s+not\s+found|looking\s+for\s+something\??|we\s+couldn'?t\s+find\s+that\s+page|amazon\s+sign[\s-]*in|sign[\s-]*in|password\s+assistance|two[\s-]*step\s+verification|service\s+unavailable|503\s+service|500\s+internal|roboterpr[üu]fung|seite\s+nicht\s+gefunden|amazon[\s-]*anmeldung|es\s+tut\s+uns\s+leid|etwas\s+ist\s+schiefgelaufen|v[ée]rification\s+robot|contr[ôo]le\s+de\s+s[ée]curit[ée]|page\s+(?:non\s+trouv[ée]e|introuvable)|connexion\s+amazon|une\s+erreur\s+s['\u2019]est\s+produite|comprobaci[óo]n\s+de\s+robot|p[áa]gina\s+no\s+encontrada|iniciar\s+sesi[óo]n|algo\s+sali[óo]\s+mal|controllo\s+robot|pagina\s+non\s+trovata|accedi\s+ad\s+amazon|qualcosa\s+[èe]\s+andato\s+storto|si\s+[èe]\s+verificato\s+un\s+errore|ロボットによるアクセス|ロボットチェック|ページが見つかりません|申し訳ございません|エラーが発生しました|問題が発生しました|amazon\s*サインイン)/i;

  if (
    document.querySelector('form[name="signIn"], #ap_email, #captchacharacters, form[action*="/errors/validateCaptcha"]')
    || blockedPagePattern.test(document.title ?? "")
  ) {
    return null;
  }

  const candidates = collectCandidateTexts()
    .map((value) => cleanBrand(value))
    .filter((value): value is string => Boolean(value));

  return candidates.find((candidate) => !looksWeakBrand(candidate)) ?? candidates[0] ?? null;

  function collectCandidateTexts(): string[] {
    const values: string[] = [];
    const selectors = [
      '[data-testid="store-name"]',
      "#pageTitle",
      "main h1",
      "header h1",
      '[class*="storeName"]',
      '[class*="store-name"]',
      '[class*="Storefront"]',
      '[class*="storefront"]',
      'header img[alt]',
      '[class*="store"] img[alt]'
    ];

    for (const selector of selectors) {
      for (const element of Array.from(document.querySelectorAll<HTMLElement | HTMLImageElement>(selector))) {
        values.push(
          element.getAttribute("aria-label") ?? "",
          element.getAttribute("title") ?? "",
          element.getAttribute("alt") ?? "",
          element.textContent ?? ""
        );
      }
    }

    for (const selector of ['meta[property="og:site_name"]', 'meta[property="og:title"]', 'meta[name="title"]', 'meta[name="twitter:title"]']) {
      const content = document.querySelector<HTMLMetaElement>(selector)?.content ?? "";
      if (content) {
        values.push(content);
      }
    }

    values.push(document.title ?? "");
    return values;
  }

  function cleanBrand(value: string | null | undefined): string | null {
    const raw = value?.replace(/[\u200E\u200F\u202A-\u202E]/g, "").replace(/\s+/g, " ").trim() ?? "";
    if (!raw || blockedPagePattern.test(raw)) {
      return null;
    }

    let text = raw
      .replace(/^Amazon(?:\.[A-Za-z.]+)?\s*[:|\-]\s*/i, "")
      .replace(/^(?:Visit\s+the|Besuchen\s+Sie\s+den|Visite[rz]\s+la\s+(?:boutique|Store)(?:\s+de)?|Visita\s+la\s+(?:tienda|Store)(?:\s+de)?|Visita\s+(?:lo\s+Store|il\s+negozio)(?:\s+di)?)\s+/i, "")
      .replace(/^(?:Boutique\s+(?:officielle\s+)?(?:de\s+)?|Tienda\s+(?:oficial\s+)?(?:de\s+)?|Store\s+(?:ufficiale\s+)?(?:di\s+)?|Negozio\s+(?:di\s+)?)/i, "")
      .replace(/\b(?:Official\s+Store(?:front)?|Offizieller\s+Store|Boutique\s+officielle|Tienda\s+oficial|Store\s+ufficiale)\b/gi, "")
      .replace(/\bStorefront\b/gi, "")
      .replace(/(?:\s*-\s*Store|\s+Store|のストアを表示|公式ストア|ストア)$/i, "")
      .replace(/\s+(?:on|bei|sur|en|su)\s+Amazon.*$/i, "")
      .replace(/\s*[-|]\s*Amazon(?:\.[A-Za-z.]+)?$/i, "")
      .trim();

    if (!text || text.length > 80 || blockedPagePattern.test(text)) {
      return null;
    }

    if (/^(?:amazon(?:\.[a-z.]+)?|shop|store|storefront|home|boutique|tienda|negozio|ストア|404|error)$/i.test(text)) {
      return null;
    }

    return text;
  }

  function looksWeakBrand(value: string): boolean {
    const normalized = value.replace(/\s+/g, " ").trim().toLowerCase();
    const weakExact = new Set([
      "n/a", "na", "none", "null", "unknown", "generic", "unbranded", "no brand", "non-branded", "not applicable",
      "ohne marke", "markenlos", "unbekannt", "sans marque", "générique", "generique", "inconnu",
      "sin marca", "genérico", "generico", "desconocido", "senza marca", "sconosciuto",
      "ノーブランド", "ブランドなし", "不明"
    ]);
    if (weakExact.has(normalized)) {
      return true;
    }

    const tokens = normalized
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    if (tokens.length === 0) {
      return true;
    }

    const genericTokens = new Set([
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

    return tokens.every((token) => genericTokens.has(token));
  }
}
