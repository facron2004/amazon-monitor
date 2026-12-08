import { afterEach, describe, expect, it } from "vitest";
import { extractBestSellerCards, inferCurrency, dealPatterns, promoMatch } from "./bestseller-card-parser.js";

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
    const key = match[1].toLowerCase();
    attrs[key] = match[2] ?? match[3] ?? match[4] ?? "";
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
      const textNode: FakeNode = {
        tagName: "#text",
        attrs: {},
        children: [],
        parent: stack[stack.length - 1],
        textParts: [match[5]]
      };
      stack[stack.length - 1].children.push(textNode);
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

  get alt(): string {
    return this.node.attrs.alt ?? "";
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
    const joined = pieces.join(blockTags.has(this.node.tagName) ? "\n" : "");
    return joined;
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
    const prev = tokens[tokenIdx - 1];
    if (prev === ">") {
      return matchFrom(nodePtr.parent, tokenIdx - 2);
    }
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

describe("extractBestSellerCards", () => {
  it("prioritizes #gridItemRoot over inner faceout divs so .zg-bdg-text rank is preserved", () => {
    setDom(`
      <ol id="zg-ordered-list">
        <div id="gridItemRoot" class="zg-grid-general-faceout" data-asin="B0RANK0005">
          <span class="zg-bdg-text">#5</span>
          <div class="p13n-sc-uncoverable-faceout" data-asin="B0RANK0005">
            <a href="/dp/B0RANK0005">
              <span class="_p13n-sc-css-line-clamp-3_abc12">Acme Nugget Ice Maker</span>
            </a>
            <span class="_p13n-sc-price_xyz99">$199.99</span>
          </div>
        </div>
        <div id="gridItemRoot" data-asin="B0RANK0002">
          <div class="zg-grid-general-faceout" data-asin="B0RANK0002">
            <a href="/dp/B0RANK0002"><span class="p13n-sc-truncate">Second Ice Maker</span></a>
          </div>
          <span class="zg-bdg-text">#2</span>
        </div>
      </ol>
    `);

    const items = extractBestSellerCards({ categoryName: "Ice Makers", categoryUrl: "https://www.amazon.com/zgbs" });

    expect(items.map((item) => ({ asin: item.asin, rank: item.rank, title: item.title, currentPrice: item.currentPrice }))).toEqual([
      { asin: "B0RANK0002", rank: 2, title: "Second Ice Maker", currentPrice: null },
      { asin: "B0RANK0005", rank: 5, title: "Acme Nugget Ice Maker", currentPrice: 199.99 }
    ]);
  });

  it("scopes fallback [data-asin] cards to #zg-ordered-list, .p13n-gridRow, and main", () => {
    setDom(`
      <aside data-asin="B0ADSIDE01">
        <a href="/dp/B0ADSIDE01"><span>Sponsored Ad Outside Main</span></a>
      </aside>
      <main>
        <div data-asin="B0MAIN0001">
          <span class="zg-bdg-text">#1</span>
          <a href="/dp/B0MAIN0001"><span>Main List Product</span></a>
        </div>
      </main>
    `);

    const items = extractBestSellerCards({ categoryName: "Appliances", categoryUrl: "https://www.amazon.com/zgbs" });
    expect(items.map((item) => item.asin)).toEqual(["B0MAIN0001"]);
  });

  it("parses EU dot-thousands without cents, JP full-width yen, and standardized ISO currency codes", () => {
    setDom(`
      <main>
        <div id="gridItemRoot" data-asin="B0DEPRICE1">
          <span class="zg-bdg-text">#1</span>
          <a href="/dp/B0DEPRICE1"><span>DE Ice Maker</span></a>
          <span class="_p13n-sc-price_123">1.299 €</span>
          <i class="a-icon-star-mini"><span class="a-icon-alt" hidden>4,7 von 5 Sternen</span></i>
          <a href="/product-reviews/B0DEPRICE1"><span aria-label="1.234 Sternebeurteilungen">1.234</span></a>
        </div>
        <div id="gridItemRoot" data-asin="B0UKPRICE1">
          <span class="zg-bdg-text">#2</span>
          <a href="/dp/B0UKPRICE1"><span>UK Ice Maker</span></a>
          <span class="p13n-sc-price">£89.99</span>
        </div>
        <div id="gridItemRoot" data-asin="B0JPPRICE1">
          <span class="zg-bdg-text">#3</span>
          <a href="/dp/B0JPPRICE1"><span>JP Ice Maker</span></a>
          <span class="p13n-sc-price">￥12,800</span>
          <a href="/product-reviews/B0JPPRICE1"><span>1,234個の評価</span></a>
        </div>
      </main>
    `, "https://www.amazon.de");

    const items = extractBestSellerCards({ categoryName: "Ice Makers", categoryUrl: "https://www.amazon.de/zgbs" });
    expect(items).toMatchObject([
      { asin: "B0DEPRICE1", currentPrice: 1299, currency: "EUR", rating: 4.7, reviewCount: 1234 },
      { asin: "B0UKPRICE1", currentPrice: 89.99, currency: "GBP" },
      { asin: "B0JPPRICE1", currentPrice: 12800, currency: "JPY", reviewCount: 1234 }
    ]);
  });

  it("reads imageUrl from data-src, srcset, and data-a-dynamic-image when src is missing or a placeholder", () => {
    setDom(`
      <main>
        <div id="gridItemRoot" data-asin="B0IMG00001">
          <span class="zg-bdg-text">#1</span>
          <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" data-src="https://example.com/data-src.jpg" alt="Data Src">
        </div>
        <div id="gridItemRoot" data-asin="B0IMG00002">
          <span class="zg-bdg-text">#2</span>
          <img srcset="https://example.com/1x.jpg 1x, https://example.com/2x.jpg 2x" alt="Srcset">
        </div>
        <div id="gridItemRoot" data-asin="B0IMG00003">
          <span class="zg-bdg-text">#3</span>
          <img data-a-dynamic-image='{"https://example.com/small.jpg":[200,200],"https://example.com/large.jpg":[600,600]}' alt="Dynamic">
        </div>
      </main>
    `);

    const items = extractBestSellerCards({ categoryName: "Test", categoryUrl: "https://www.amazon.com/zgbs" });
    expect(items.map((item) => item.imageUrl)).toEqual([
      "https://example.com/data-src.jpg",
      "https://example.com/2x.jpg",
      "https://example.com/large.jpg"
    ]);
  });

  it("syncs inferCurrency and dealPatterns with parser-utils", () => {
    expect(inferCurrency("£19.99")).toBe("GBP");
    expect(inferCurrency("19,99 €")).toBe("EUR");
    expect(inferCurrency("￥1,299")).toBe("JPY");
    expect(inferCurrency("CAD 49.99")).toBe("CAD");
    expect(inferCurrency("AUD 39.99")).toBe("AUD");
    expect(promoMatch("Today's Deals", dealPatterns())).toBe("Today's Deals");
    expect(promoMatch("Save 20%", dealPatterns())).toBe("Save 20%");
    expect(promoMatch("Befristetes Angebot", dealPatterns())).toBe("Befristetes Angebot");
  });
});
