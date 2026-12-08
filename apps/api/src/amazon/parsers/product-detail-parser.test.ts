import { afterEach, describe, expect, it } from "vitest";
import { extractProductDetailRanks, dealPatterns, promoMatch } from "./product-detail-parser.js";

interface FakeNode {
  tagName: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  parent: FakeNode | null;
  textParts: string[];
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(raw)) !== null) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return attrs;
}

function buildFakeDom(html: string): FakeNode {
  const root: FakeNode = { tagName: "body", attrs: {}, children: [], parent: null, textParts: [] };
  const stack: FakeNode[] = [root];
  const voidTags = new Set(["img", "input", "br", "hr", "meta", "link"]);
  const tokenRegex = /<\/([A-Za-z0-9-]+)\s*>|<([A-Za-z0-9-]+)([^>]*?)\s*(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(html)) !== null) {
    if (match[1]) {
      if (stack.length > 1) stack.pop();
    } else if (match[2]) {
      const node: FakeNode = {
        tagName: match[2].toLowerCase(),
        attrs: parseAttributes(match[3] ?? ""),
        children: [],
        parent: stack[stack.length - 1],
        textParts: []
      };
      stack[stack.length - 1].children.push(node);
      if (!match[4] && !voidTags.has(node.tagName)) {
        stack.push(node);
      }
    } else if (match[5]) {
      stack[stack.length - 1].children.push({
        tagName: "#text",
        attrs: {},
        children: [],
        parent: stack[stack.length - 1],
        textParts: [match[5]]
      });
    }
  }
  return root;
}

class FakeElement {
  private readonly node: FakeNode;

  constructor(node: FakeNode) {
    this.node = node;
  }

  get id(): string {
    return this.node.attrs.id ?? "";
  }

  get className(): string {
    return this.node.attrs.class ?? "";
  }

  get value(): string {
    return this.node.attrs.value ?? "";
  }

  get textContent(): string {
    if (this.node.tagName === "#text") return this.node.textParts.join("");
    return this.node.children.map((child) => new FakeElement(child).textContent).join("");
  }

  get innerText(): string {
    if ("hidden" in this.node.attrs) return "";
    if (this.node.tagName === "#text") return this.node.textParts.join("");
    const pieces: string[] = [];
    for (const child of this.node.children) {
      if (child.tagName === "#text") {
        pieces.push(child.textParts.join(""));
      } else {
        const text = new FakeElement(child).innerText;
        if (text) pieces.push(text);
      }
    }
    const blockTags = new Set(["div", "p", "li", "tr", "h1", "h2", "section", "article"]);
    const sep = this.node.tagName === "tr" ? " " : blockTags.has(this.node.tagName) ? "\n" : "";
    return pieces.join(sep);
  }

  get innerHTML(): string {
    return "";
  }

  getAttribute(name: string): string | null {
    const key = name.toLowerCase();
    return Object.prototype.hasOwnProperty.call(this.node.attrs, key) ? this.node.attrs[key] : null;
  }

  matches(selectorList: string): boolean {
    return splitTopLevel(selectorList, ",").some((sel) => matchesComplex(this.node, sel.trim()));
  }

  closest(selectorList: string): FakeElement | null {
    let cur: FakeNode | null = this.node;
    while (cur && cur.tagName !== "#text") {
      if (new FakeElement(cur).matches(selectorList)) return new FakeElement(cur);
      cur = cur.parent;
    }
    return null;
  }

  querySelector<T extends FakeElement = FakeElement>(selectorList: string): T | null {
    return (this.querySelectorAll<T>(selectorList)[0] ?? null) as T | null;
  }

  querySelectorAll<T extends FakeElement = FakeElement>(selectorList: string): T[] {
    const selectors = splitTopLevel(selectorList, ",");
    const matchedNodes: FakeNode[] = [];
    const seen = new Set<FakeNode>();
    const walk = (node: FakeNode) => {
      for (const child of node.children) {
        if (child.tagName === "#text") continue;
        if (selectors.some((sel) => matchesComplex(child, sel.trim())) && !seen.has(child)) {
          seen.add(child);
          matchedNodes.push(child);
        }
        walk(child);
      }
    };
    walk(this.node);
    return matchedNodes.map((n) => new FakeElement(n) as T);
  }
}

function splitTopLevel(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depthParen += 1;
    else if (ch === ")") depthParen -= 1;
    else if (ch === "[") depthBracket += 1;
    else if (ch === "]") depthBracket -= 1;
    else if (ch === sep && depthParen === 0 && depthBracket === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

function matchesComplex(node: FakeNode, selector: string): boolean {
  const tokens: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote: string | null = null;
  let current = "";
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "(") {
      depthParen += 1;
      current += ch;
    } else if (ch === ")") {
      depthParen -= 1;
      current += ch;
    } else if (ch === "[") {
      depthBracket += 1;
      current += ch;
    } else if (ch === "]") {
      depthBracket -= 1;
      current += ch;
    } else if ((ch === " " || ch === ">") && depthParen === 0 && depthBracket === 0) {
      if (current.trim()) tokens.push(current.trim());
      if (ch === ">") tokens.push(">");
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) tokens.push(current.trim());
  if (tokens.length === 0) return false;

  const matchFrom = (nodePtr: FakeNode | null, tokenIdx: number): boolean => {
    if (!nodePtr || nodePtr.tagName === "#text") return false;
    const token = tokens[tokenIdx];
    if (!matchesCompound(nodePtr, token)) return false;
    if (tokenIdx === 0) return true;
    if (tokens[tokenIdx - 1] === ">") return matchFrom(nodePtr.parent, tokenIdx - 2);
    let ancestor = nodePtr.parent;
    while (ancestor) {
      if (matchFrom(ancestor, tokenIdx - 1)) return true;
      ancestor = ancestor.parent;
    }
    return false;
  };
  return matchFrom(node, tokens.length - 1);
}

function matchesCompound(node: FakeNode, compound: string): boolean {
  let rest = compound;
  while (rest.length > 0) {
    if (rest.startsWith(":not(")) {
      let depth = 0;
      let end = -1;
      for (let i = 4; i < rest.length; i += 1) {
        if (rest[i] === "(") depth += 1;
        else if (rest[i] === ")") {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      if (end === -1) return false;
      const inner = rest.slice(5, end);
      if (splitTopLevel(inner, ",").some((sub) => matchesCompound(node, sub))) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      if (end === -1) return false;
      const expr = rest.slice(1, end).trim();
      const attrMatch = /^([A-Za-z0-9_-]+)\s*(?:([*^$]?=)\s*(?:"([^"]*)"|'([^']*)')(?:\s+(i))?)?$/.exec(expr);
      if (!attrMatch) return false;
      const attrName = attrMatch[1].toLowerCase();
      const hasAttr = Object.prototype.hasOwnProperty.call(node.attrs, attrName);
      if (!attrMatch[2]) {
        if (!hasAttr) return false;
      } else {
        if (!hasAttr) return false;
        let actual = node.attrs[attrName] ?? "";
        let expected = attrMatch[3] ?? attrMatch[4] ?? "";
        if (attrMatch[5]?.toLowerCase() === "i") {
          actual = actual.toLowerCase();
          expected = expected.toLowerCase();
        }
        if (attrMatch[2] === "=" && actual !== expected) return false;
        if (attrMatch[2] === "*=" && !actual.includes(expected)) return false;
        if (attrMatch[2] === "^=" && !actual.startsWith(expected)) return false;
        if (attrMatch[2] === "$=" && !actual.endsWith(expected)) return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest.startsWith("#")) {
      const m = /^#([A-Za-z0-9_-]+)/.exec(rest);
      if (!m || node.attrs.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(".")) {
      const m = /^\.([A-Za-z0-9_-]+)/.exec(rest);
      const classes = (node.attrs.class ?? "").split(/\s+/).filter(Boolean);
      if (!m || !classes.includes(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else {
      const m = /^([A-Za-z0-9_-]+|\*)/.exec(rest);
      if (!m) return false;
      if (m[1] !== "*" && node.tagName !== m[1].toLowerCase()) return false;
      rest = rest.slice(m[0].length);
    }
  }
  return true;
}

function setDom(html: string, url = "https://www.amazon.com/dp/B0TEST1234"): void {
  const parsedUrl = new URL(url);
  const body = new FakeElement(buildFakeDom(html));
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      body,
      documentElement: body,
      querySelector: <T extends FakeElement>(sel: string) => body.querySelector<T>(sel),
      querySelectorAll: <T extends FakeElement>(sel: string) => body.querySelectorAll<T>(sel)
    }
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin: parsedUrl.origin, hostname: parsedUrl.hostname } }
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "document");
  Reflect.deleteProperty(globalThis, "window");
});

describe("extractProductDetailRanks", () => {
  it("extracts BSR, review counts, brand, and store link on DE, FR, ES, IT, and JP pages", () => {
    setDom(`
      <div id="centerCol">
        <span id="productTitle">EUHOMY Eiswürfelbereiter</span>
        <a id="bylineInfo" href="/stores/EUHOMY/page/1">Besuchen Sie den EUHOMY-Store</a>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="4,6 von 5 Sternen"></span>
          <span id="acrCustomerReviewText">1.234 Sternebeurteilungen</span>
        </div>
        <div id="corePriceDisplay_desktop_feature_div">
          <span class="priceToPay">
            <span class="a-price-whole">1.299</span>
            <span class="a-price-symbol">€</span>
          </span>
        </div>
      </div>
      <table id="productDetails_detailBullets_sections1">
        <tr><th>Amazon Bestseller-Rang</th><td>Nr. 1.234 in Küche, Haushalt & Wohnen (Siehe Top 100 in Küche, Haushalt & Wohnen) Nr. 12 in Eiswürfelbereiter</td></tr>
        <tr><th>Im Angebot von amazon.de seit</th><td>21. Juni 2024</td></tr>
      </table>
    `, "https://www.amazon.de/dp/B0DE0001");

    const de = extractProductDetailRanks({ rating: true, reviewCount: true });
    expect(de).toMatchObject({
      brand: "EUHOMY",
      storeUrl: "https://www.amazon.de/stores/EUHOMY/page/1",
      currentPrice: 1299,
      currency: "EUR",
      rating: 4.6,
      reviewCount: 1234,
      bsrRank: 12,
      bsrCategory: "Eiswürfelbereiter",
      dateFirstAvailable: "2024-06-21"
    });

    setDom(`
      <div id="centerCol">
        <span id="productTitle">Machine à glaçons</span>
        <a id="bylineInfo" href="/stores/AcmeFR/page/1">Visiter la boutique AcmeFR</a>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="4,4 sur 5 étoiles"></span>
          <span id="acrCustomerReviewText">1\u202F234 évaluations</span>
        </div>
      </div>
      <div id="detailBullets_feature_div">
        <ul>
          <li><span class="a-text-bold">Classement des meilleures ventes d'Amazon :</span> 1 234 en Cuisine et Maison (Voir les 100 premiers en Cuisine et Maison) n° 15 en Machines à glaçons</li>
          <li><span class="a-text-bold">Date de mise en ligne sur Amazon.fr :</span> 14 mars 2026</li>
        </ul>
      </div>
    `, "https://www.amazon.fr/dp/B0FR0001");

    const fr = extractProductDetailRanks({ rating: true, reviewCount: true });
    expect(fr).toMatchObject({
      brand: "AcmeFR",
      rating: 4.4,
      reviewCount: 1234,
      bsrRank: 15,
      bsrCategory: "Machines à glaçons",
      dateFirstAvailable: "2026-03-14"
    });

    setDom(`
      <div id="centerCol">
        <span id="productTitle">Máquina de hielo ES</span>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="4,5 de 5 estrellas"></span>
          <span id="acrCustomerReviewText">890 valoraciones</span>
        </div>
      </div>
      <table id="productDetails_techSpec_section_1">
        <tr><th>Marca</th><td>AcmeES</td></tr>
      </table>
      <table id="productDetails_detailBullets_sections1">
        <tr><th>Clasificación en los más vendidos de Amazon</th><td>nº 2.345 en Hogar y cocina (Ver el Top 100 en Hogar y cocina) n.º 9 en Máquinas de hielo</td></tr>
        <tr><th>Producto en Amazon.es desde</th><td>5 septiembre 2025</td></tr>
      </table>
    `, "https://www.amazon.es/dp/B0ES0001");

    expect(extractProductDetailRanks()).toMatchObject({
      brand: "AcmeES",
      rating: 4.5,
      reviewCount: 890,
      bsrRank: 9,
      bsrCategory: "Máquinas de hielo",
      dateFirstAvailable: "2025-09-05"
    });

    setDom(`
      <div id="centerCol">
        <span id="productTitle">Macchina per il ghiaccio IT</span>
        <a id="bylineInfo" href="/stores/AcmeIT/page/1">Visita lo Store di AcmeIT</a>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="4,3 su 5 stelle"></span>
          <span id="acrCustomerReviewText">650 voti</span>
        </div>
      </div>
      <table id="productDetails_detailBullets_sections1">
        <tr><th>Posizione nella classifica Bestseller di Amazon</th><td>n. 3.456 in Casa e cucina (Visualizza i Top 100 nella categoria Casa e cucina) n. 7 in Macchine per il ghiaccio</td></tr>
        <tr><th>Disponibile su Amazon.it a partire dal</th><td>9 settembre 2025</td></tr>
      </table>
    `, "https://www.amazon.it/dp/B0IT0001");

    expect(extractProductDetailRanks()).toMatchObject({
      brand: "AcmeIT",
      rating: 4.3,
      reviewCount: 650,
      bsrRank: 7,
      bsrCategory: "Macchine per il ghiaccio",
      dateFirstAvailable: "2025-09-09"
    });

    setDom(`
      <div id="centerCol">
        <span id="productTitle">JP 製氷機</span>
        <a id="bylineInfo" href="/stores/AcmeJP/page/1">AcmeJPのストアを表示</a>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="5つ星のうち4.2"></span>
          <span id="acrCustomerReviewText">1,234個の評価</span>
        </div>
        <div id="corePriceDisplay_desktop_feature_div">
          <span class="priceToPay"><span class="a-offscreen">￥12,800</span></span>
        </div>
      </div>
      <table id="productDetails_detailBullets_sections1">
        <tr><th>Amazon 売れ筋ランキング</th><td>- 1,234位ホーム＆キッチン (ホーム＆キッチンの売れ筋ランキングを見る) - 12位製氷機</td></tr>
        <tr><th>Amazon.co.jp での取り扱い開始日</th><td>2025/09/14</td></tr>
      </table>
    `, "https://www.amazon.co.jp/dp/B0JP0001");

    expect(extractProductDetailRanks({ rating: true, reviewCount: true })).toMatchObject({
      brand: "AcmeJP",
      currentPrice: 12800,
      currency: "JPY",
      rating: 4.2,
      reviewCount: 1234,
      bsrRank: 12,
      bsrCategory: "製氷機",
      dateFirstAvailable: "2025-09-14"
    });
  });

  it("prioritizes .priceToPay, reconstructs whole+fraction when .a-offscreen is missing, and excludes .basisPrice", () => {
    setDom(`
      <div id="corePriceDisplay_desktop_feature_div">
        <span class="basisPrice"><span class="a-offscreen">$399.99</span></span>
        <span class="priceToPay">
          <span class="a-offscreen"></span>
          <span class="a-price-symbol">$</span>
          <span class="a-price-whole">249</span>
          <span class="a-price-fraction">95</span>
        </span>
      </div>
    `);
    expect(extractProductDetailRanks()).toMatchObject({
      currentPrice: 249.95,
      originalPrice: 399.99,
      currency: "$"
    });

    setDom(`
      <div id="corePriceDisplay_desktop_feature_div">
        <span class="basisPrice"><span class="a-offscreen">$399.99</span></span>
      </div>
    `);
    expect(extractProductDetailRanks()).toMatchObject({
      currentPrice: null,
      originalPrice: 399.99
    });
  });

  it("reads seller text from modern #fulfillerInfoFeature_feature_div and #merchantInfoFeature_feature_div", () => {
    setDom(`
      <div id="fulfillerInfoFeature_feature_div">Ships from Amazon</div>
      <div id="merchantInfoFeature_feature_div">Sold by AcmeStore</div>
    `);
    expect(extractProductDetailRanks().sellerText).toBe("Ships from Amazon · Sold by AcmeStore");
  });

  it("handles MM/DD/YYYY dates and avoids reading 20/24 from year 2024 when day is omitted", () => {
    setDom(`
      <div id="detailBullets_feature_div">
        <ul><li>Date First Available: 06/21/2024</li></ul>
      </div>
    `, "https://www.amazon.com/dp/B0DATE0001");
    expect(extractProductDetailRanks().dateFirstAvailable).toBe("2024-06-21");

    setDom(`
      <div id="detailBullets_feature_div">
        <ul><li>Date First Available: June 2024</li></ul>
      </div>
    `, "https://www.amazon.com/dp/B0DATE0002");
    expect(extractProductDetailRanks().dateFirstAvailable).toBe("2024-06-01");
  });

  it("scopes findStoreLink to #centerCol, #bylineInfo, #brandByline_feature_div and handles directional marks in tables", () => {
    setDom(`
      <div id="adBanner"><a href="/stores/CompetitorAd/page/9">Visit the CompetitorAd Store</a></div>
      <div id="centerCol">
        <div id="sp_detail_ad"><a href="/stores/SponsoredInside/page/2">Visit the SponsoredInside Store</a></div>
        <span id="productTitle">Test Item</span>
      </div>
      <ul id="detailBullets_feature_div">
        <li><span class="a-text-bold">Marke \u200F:\u200E</span> <span>RealBrandDE</span></li>
      </ul>
    `, "https://www.amazon.de/dp/B0BRAND001");

    expect(extractProductDetailRanks()).toMatchObject({
      storeUrl: null,
      brand: "RealBrandDE"
    });
  });

  it("does not false-match broad 'deal' inside product descriptions", () => {
    setDom(`
      <div id="centerCol">
        <span class="dealBadge">Great deal on this ice maker</span>
      </div>
    `);
    expect(extractProductDetailRanks().dealBadge).toBeNull();
    expect(promoMatch("Great deal on this unit", dealPatterns())).toBeNull();
    expect(promoMatch("Deal", dealPatterns())).toBe("Deal");
  });
});
