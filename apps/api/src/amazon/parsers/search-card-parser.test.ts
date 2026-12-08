import { afterEach, describe, expect, it } from "vitest";
import { extractSearchCards, extractSearchResultMeta } from "./search-card-parser.js";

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

  get src(): string {
    return this.node.attrs.src ?? "";
  }

  get parentElement(): FakeElement | null {
    return this.node.parent && this.node.parent.tagName !== "#root" ? new FakeElement(this.node.parent) : null;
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
    return pieces.join(blockTags.has(this.node.tagName) ? "\n" : "");
  }

  hasAttribute(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.node.attrs, name.toLowerCase());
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

function setDom(html: string, origin = "https://www.amazon.com"): void {
  const docElement = new FakeElement(buildFakeDom(html));
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      querySelector: <T extends FakeElement>(sel: string) => docElement.querySelector<T>(sel),
      querySelectorAll: <T extends FakeElement>(sel: string) => docElement.querySelectorAll<T>(sel)
    }
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin } }
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "document");
  Reflect.deleteProperty(globalThis, "window");
});

describe("extractSearchCards", () => {
  it("supports all SEARCH_CARD_SELECTOR root shapes while skipping blank placeholders and nested swatch ASINs", () => {
    setDom(`
      <div data-component-type="s-search-result" data-asin="B0CARD0001">
        <h2><a href="/dp/B0CARD0001"><span>First Result</span></a></h2>
        <li data-asin="B0SWATCH01">Color swatch</li>
      </div>
      <div data-testid="product-card">
        <h2><a href="/dp/B0CARD0002"><span>Testid Card</span></a></h2>
      </div>
      <div class="s-result-item" data-asin="B0CARD0003">
        <h2><span>Result Item Card</span></h2>
      </div>
      <div class="s-result-item" data-asin="">
        <div data-asin="B0WIDGETAD">Ad carousel item inside empty slot</div>
      </div>
      <div data-asin="B0CARD0004">
        <h2><span>Bare Data Asin Card</span></h2>
      </div>
    `, "https://www.amazon.de");

    const items = extractSearchCards();
    expect(items.map((item) => item.asin)).toEqual(["B0CARD0001", "B0CARD0002", "B0CARD0003", "B0CARD0004"]);
    expect(items[2].productUrl).toBe("https://www.amazon.de/dp/B0CARD0003");
  });

  it("falls back to www.amazon.com when window.location.origin is null", () => {
    setDom(`
      <div data-component-type="s-search-result" data-asin="B0NULLORG1">
        <h2><span>Fallback Origin Card</span></h2>
      </div>
    `, "null");

    const items = extractSearchCards();
    expect(items[0].productUrl).toBe("https://www.amazon.com/dp/B0NULLORG1");
  });

  it("localizes isSponsored without false-matching 'sponsored' in product titles or hidden nodes", () => {
    setDom(`
      <div data-component-type="s-search-result" data-asin="B0ORGANIC1">
        <h2><a href="/dp/B0ORGANIC1"><span>Acme Sponsored Edition Ice Maker</span></a></h2>
        <div hidden>Sponsored</div>
      </div>
      <div data-component-type="s-search-result" data-asin="B0SPONSDE1">
        <span class="puis-sponsored-label-text">Gesponsert</span>
        <h2><a href="/dp/B0SPONSDE1"><span>DE Ice Maker</span></a></h2>
      </div>
      <div data-component-type="s-search-result" data-asin="B0SPONSFR1">
        <span class="s-label-popover-default">Sponsorisé</span>
        <h2><a href="/dp/B0SPONSFR1"><span>FR Ice Maker</span></a></h2>
      </div>
      <div data-component-type="s-search-result" data-asin="B0SPONSES1">
        <div>Patrocinado</div>
        <h2><a href="/dp/B0SPONSES1"><span>ES Ice Maker</span></a></h2>
      </div>
      <div data-component-type="s-search-result" data-asin="B0SPONSIT1">
        <span aria-label="Sponsorizzato">Info</span>
        <h2><a href="/dp/B0SPONSIT1"><span>IT Ice Maker</span></a></h2>
      </div>
      <div data-component-type="s-search-result" data-asin="B0SPONSJP1">
        <span class="a-color-secondary">スポンサー</span>
        <h2><a href="/dp/B0SPONSJP1"><span>JP Ice Maker</span></a></h2>
      </div>
      <div data-component-type="s-search-result" data-asin="B0SSPACLK1">
        <h2><a href="/sspa/click?url=/dp/B0SSPACLK1"><span>Sspa Click Ad</span></a></h2>
      </div>
    `);

    const items = extractSearchCards();
    expect(items.map((item) => ({ asin: item.asin, isSponsored: item.isSponsored }))).toEqual([
      { asin: "B0ORGANIC1", isSponsored: false },
      { asin: "B0SPONSDE1", isSponsored: true },
      { asin: "B0SPONSFR1", isSponsored: true },
      { asin: "B0SPONSES1", isSponsored: true },
      { asin: "B0SPONSIT1", isSponsored: true },
      { asin: "B0SPONSJP1", isSponsored: true },
      { asin: "B0SSPACLK1", isSponsored: true }
    ]);
  });

  it("extracts localized coupons, deals, badges, EU/JP list prices, ratings, and image fallbacks", () => {
    setDom(`
      <div data-component-type="s-search-result" data-asin="B0DELOCAL1">
        <div data-cy="badge-recipe"><span class="a-badge-text">Amazons Tipp</span></div>
        <h2><a href="/dp/B0DELOCAL1"><span>DE Ice Maker</span></a></h2>
        <img class="s-image" data-src="https://example.com/de-lazy.jpg">
        <i class="a-icon-star-mini"><span class="a-icon-alt" hidden>4,6 von 5 Sternen</span></i>
        <a href="/product-reviews/B0DELOCAL1"><span aria-label="1.234 Bewertungen">1.234</span></a>
        <div class="puis-price-instructions-style">
          <div class="a-row a-size-base a-color-base">UVP: 1.499,00 €</div>
          <div class="a-row a-size-base a-color-base">1.299 € (3 Angebote)</div>
        </div>
        <span class="s-coupon-unclipped">10 % Coupon anwenden</span>
        <span class="a-badge-text">Befristetes Angebot</span>
        <span>1.000+ Mal im letzten Monat gekauft</span>
      </div>
      <div data-component-type="s-search-result" data-asin="B0JPLOCAL1">
        <h2><a href="/dp/B0JPLOCAL1"><span>JP Ice Maker</span></a></h2>
        <img class="s-image" data-a-dynamic-image='{"https://example.com/jp.jpg":[400,400]}'>
        <span aria-label="5つ星のうち4.3">4.3</span>
        <a href="/product-reviews/B0JPLOCAL1"><span>520個の評価</span></a>
        <div class="puis-price-instructions-style">
          <div class="a-row a-size-base a-color-base">参考価格: ￥15,800</div>
          <div class="a-row a-size-base a-color-base">￥12,800</div>
        </div>
        <span class="a-color-price">5% OFF クーポンあり</span>
        <span class="a-badge-text">特選タイムセール</span>
      </div>
    `, "https://www.amazon.de");

    const items = extractSearchCards();
    expect(items[0]).toMatchObject({
      asin: "B0DELOCAL1",
      imageUrl: "https://example.com/de-lazy.jpg",
      currentPrice: 1299,
      originalPrice: 1499,
      currency: "EUR",
      rating: 4.6,
      reviewCount: 1234,
      couponText: "10 % Coupon anwenden",
      dealBadge: "Befristetes Angebot",
      cardBadge: "Amazon's Choice",
      boughtInPastMonth: 1000
    });
    expect(items[1]).toMatchObject({
      asin: "B0JPLOCAL1",
      imageUrl: "https://example.com/jp.jpg",
      currentPrice: 12800,
      originalPrice: 15800,
      currency: "JPY",
      rating: 4.3,
      reviewCount: 520,
      couponText: "5% OFF クーポンあり",
      dealBadge: "特選タイムセール"
    });
  });
});

describe("extractSearchResultMeta", () => {
  it("parses French and Japanese result headers and ignores dimension ranges inside product cards", () => {
    setDom(`
      <div data-component-type="s-search-result" data-asin="B0TRAP0001">
        <span class="a-color-state">1-2 day delivery</span>
      </div>
      <div data-component-type="s-result-info-bar">
        <h2>1-48 sur plus de 10 000 résultats</h2>
      </div>
    `);
    expect(extractSearchResultMeta()).toEqual({
      start: 1,
      end: 48,
      total: 10000,
      perPage: 48,
      text: "1-48 sur plus de 10 000 résultats"
    });

    setDom(`
      <div data-component-type="s-result-info-bar">
        <span>検索結果 10,000 以上 のうち 1-48件</span>
      </div>
    `);
    expect(extractSearchResultMeta()).toEqual({
      start: 1,
      end: 48,
      total: 10000,
      perPage: 48,
      text: "検索結果 10,000 以上 のうち 1-48件"
    });
  });
});
