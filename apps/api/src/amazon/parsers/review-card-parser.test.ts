import { afterEach, describe, expect, it } from "vitest";
import {
  extractRawReviewCards,
  mapRawReviewCard,
  parseHelpfulVotes,
  parseReviewDateText,
  parseReviewRating,
  parseReviewVariant,
  parseVerifiedPurchase
} from "./review-card-parser.js";

describe("parseReviewRating", () => {
  it.each([
    ["4.5 out of 5 stars", 4.5],
    ["4,5 von 5 Sternen", 4.5],
    ["4,5 sur 5 étoiles", 4.5],
    ["5つ星のうち4.5", 4.5],
    ["4.5 de 5 estrellas", 4.5],
    ["3,0 von 5 Sternen", 3],
    ["", null],
    ["loved it", null],
    ["9.9 out of 5 stars", null]
  ])("parses %s", (input, expected) => {
    expect(parseReviewRating(input)).toBe(expected);
  });
});

describe("parseReviewDateText", () => {
  it.each([
    ["Reviewed in the United States on March 14, 2026", "2026-03-14"],
    ["Bewertet in Deutschland am 14. März 2026", "2026-03-14"],
    ["Commenté en France le 14 mars 2026", "2026-03-14"],
    ["Opinión en España el 14 de marzo de 2026", "2026-03-14"],
    ["Opinión en España el 14 de septiembre de 2026", "2026-09-14"],
    ["Recensito in Italia il 14 marzo 2026", "2026-03-14"],
    ["Recensito in Italia il 14 settembre 2026", "2026-09-14"],
    ["Commenté en France le 1er mars 2026", "2026-03-01"],
    ["2026年3月14日に日本でレビューされました", "2026-03-14"],
    ["Reviewed in Canada on December 1, 2025", "2025-12-01"],
    ["no date here", null],
    ["", null]
  ])("parses %s", (input, expected) => {
    expect(parseReviewDateText(input)).toBe(expected);
  });
});

describe("parseHelpfulVotes", () => {
  it.each([
    ["12 people found this helpful", 12],
    ["One person found this helpful", 1],
    ["Eine Person fand dies hilfreich", 1],
    ["12 Personen fanden dies hilfreich", 12],
    ["Una persona encontró esto útil", 1],
    ["A una persona le ha parecido esto útil", 1],
    ["Una persona l'ha trovato utile", 1],
    ["1 234 personnes ont trouvé cela utile", 1234],
    ["1人がこれが役に立ったと考えています", 1],
    ["38人がこれが役に立ったと考えています", 38],
    ["", null]
  ])("parses %s", (input, expected) => {
    expect(parseHelpfulVotes(input)).toBe(expected);
  });
});

describe("parseReviewVariant", () => {
  it.each([
    ["Color: Black", "Black"],
    ["Farbe: Schwarz", "Schwarz"],
    ["色: ブラック", "ブラック"],
    ["Style: 2-Pack\nColor: Black", "2-Pack"],
    ["no variant", null],
    ["", null]
  ])("parses %s", (input, expected) => {
    expect(parseReviewVariant(input)).toBe(expected);
  });
});

describe("parseVerifiedPurchase", () => {
  it("detects verified purchase across marketplaces", () => {
    expect(parseVerifiedPurchase("Verified Purchase")).toBe(true);
    expect(parseVerifiedPurchase("Verifizierter Kauf")).toBe(true);
    expect(parseVerifiedPurchase("購入済み")).toBe(true);
    expect(parseVerifiedPurchase("")).toBe(false);
    expect(parseVerifiedPurchase("Vine Voice")).toBe(false);
  });
});

describe("mapRawReviewCard", () => {
  const base = {
    externalId: "customer_review-RTEST0001",
    ratingText: "5.0 out of 5 stars",
    title: "Excellent leaf blower",
    body: "Battery lasts the whole yard.",
    dateText: "Reviewed in the United States on May 15, 2026",
    reviewerName: "Alice",
    variantText: "Color: Black",
    verifiedText: "Verified Purchase",
    helpfulText: "7 people found this helpful"
  };

  it("maps a full raw card into a structured review", () => {
    expect(mapRawReviewCard(base)).toEqual({
      externalReviewId: "customer_review-RTEST0001",
      rating: 5,
      title: "Excellent leaf blower",
      body: "Battery lasts the whole yard.",
      reviewDate: "2026-05-15",
      reviewerName: "Alice",
      variant: "Black",
      verifiedPurchase: true,
      helpfulVotes: 7
    });
  });

  it("keeps a review with an unparseable date instead of fabricating one", () => {
    const mapped = mapRawReviewCard({ ...base, dateText: "Reviewed on Tuesday" });
    expect(mapped).not.toBeNull();
    expect(mapped?.reviewDate).toBeNull();
  });

  it("drops cards without a parseable rating or without title/body", () => {
    expect(mapRawReviewCard({ ...base, ratingText: "" })).toBeNull();
    expect(mapRawReviewCard({ ...base, title: "" })).toBeNull();
    expect(mapRawReviewCard({ ...base, body: "" })).toBeNull();
  });

  it("strips star-rating and date noise bundled into the review title", () => {
    const mapped = mapRawReviewCard({
      ...base,
      title: "5.0 out of 5 stars\n\nExcellent leaf blower\nReviewed in the United States on May 15, 2026"
    });
    expect(mapped?.title).toBe("Excellent leaf blower");
  });
});

interface FakeReviewNode {
  tagName: string;
  attrs: Record<string, string>;
  children: FakeReviewNode[];
  textParts: string[];
}

function buildReviewDom(html: string): FakeReviewNode {
  const root: FakeReviewNode = { tagName: "body", attrs: {}, children: [], textParts: [] };
  const stack: FakeReviewNode[] = [root];
  const tokenRegex = /<\/([A-Za-z0-9-]+)\s*>|<([A-Za-z0-9-]+)([^>]*?)\s*(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(html)) !== null) {
    if (match[1]) {
      if (stack.length > 1) stack.pop();
    } else if (match[2]) {
      const attrs: Record<string, string> = {};
      const attrRegex = /([A-Za-z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
      let attrMatch: RegExpExecArray | null;
      while ((attrMatch = attrRegex.exec(match[3] ?? "")) !== null) {
        attrs[attrMatch[1].toLowerCase()] = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
      }
      const node: FakeReviewNode = { tagName: match[2].toLowerCase(), attrs, children: [], textParts: [] };
      stack[stack.length - 1].children.push(node);
      if (!match[4]) stack.push(node);
    } else if (match[5]) {
      stack[stack.length - 1].children.push({ tagName: "#text", attrs: {}, children: [], textParts: [match[5]] });
    }
  }
  return root;
}

class FakeReviewElement {
  private readonly node: FakeReviewNode;

  constructor(node: FakeReviewNode) {
    this.node = node;
  }

  get id(): string {
    return this.node.attrs.id ?? "";
  }

  get textContent(): string {
    if (this.node.tagName === "#text") return this.node.textParts.join("");
    return this.node.children.map((child) => new FakeReviewElement(child).textContent).join("");
  }

  get innerText(): string {
    return this.textContent;
  }

  getAttribute(name: string): string | null {
    const key = name.toLowerCase();
    return Object.prototype.hasOwnProperty.call(this.node.attrs, key) ? this.node.attrs[key] : null;
  }

  querySelector<T extends FakeReviewElement = FakeReviewElement>(selectorList: string): T | null {
    return (this.querySelectorAll<T>(selectorList)[0] ?? null) as T | null;
  }

  querySelectorAll<T extends FakeReviewElement = FakeReviewElement>(selectorList: string): T[] {
    const selectors = selectorList.split(",").map((s) => s.trim()).filter(Boolean);
    const out: FakeReviewElement[] = [];
    const walk = (node: FakeReviewNode, ancestors: FakeReviewNode[]) => {
      for (const child of node.children) {
        if (child.tagName === "#text") continue;
        if (selectors.some((sel) => matchChain(child, ancestors, sel))) {
          out.push(new FakeReviewElement(child));
        }
        walk(child, [...ancestors, child]);
      }
    };
    walk(this.node, [this.node]);
    return out as T[];
  }
}

function matchChain(node: FakeReviewNode, ancestors: FakeReviewNode[], selector: string): boolean {
  const parts = selector.split(/\s+/);
  const matchAt = (n: FakeReviewNode, anc: FakeReviewNode[], idx: number): boolean => {
    if (!matchSimple(n, parts[idx])) return false;
    if (idx === 0) return true;
    for (let i = anc.length - 1; i >= 0; i -= 1) {
      if (matchAt(anc[i], anc.slice(0, i), idx - 1)) return true;
    }
    return false;
  };
  return matchAt(node, ancestors, parts.length - 1);
}

function matchSimple(node: FakeReviewNode, compound: string): boolean {
  let rest = compound;
  while (rest.length > 0) {
    if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      const expr = rest.slice(1, end);
      const m = /^([A-Za-z0-9_-]+)\s*([*]?=)\s*"([^"]*)"$/.exec(expr);
      if (!m) return false;
      const actual = node.attrs[m[1].toLowerCase()] ?? "";
      if (m[2] === "=" && actual !== m[3]) return false;
      if (m[2] === "*=" && !actual.includes(m[3])) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(".")) {
      const m = /^\.([A-Za-z0-9_-]+)/.exec(rest);
      const classes = (node.attrs.class ?? "").split(/\s+/).filter(Boolean);
      if (!m || !classes.includes(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else {
      const m = /^([A-Za-z0-9_-]+)/.exec(rest);
      if (!m || node.tagName !== m[1].toLowerCase()) return false;
      rest = rest.slice(m[0].length);
    }
  }
  return true;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "document");
});

describe("extractRawReviewCards", () => {
  it("reads textContent fallback on [data-hook*='review-star-rating'] .a-icon-alt and avp-badge variants", () => {
    const root = new FakeReviewElement(
      buildReviewDom(`
        <div id="R_AVP_1" data-hook="review">
          <i data-hook="cmps-review-star-rating" class="a-icon a-icon-star-medium">
            <span class="a-icon-alt">4,5 de 5 estrellas</span>
          </i>
          <a data-hook="review-title">Muy bueno</a>
          <span data-hook="review-body">Funciona perfecto.</span>
          <span data-hook="review-date">Opinión en España el 14 de septiembre de 2026</span>
          <span data-hook="avp-badge">Compra verificada</span>
          <span data-hook="helpful-vote-statement">A una persona le ha parecido esto útil</span>
        </div>
        <div id="R_AVP_2" data-hook="review">
          <i data-hook="review-star-rating" class="a-icon a-icon-star-medium">
            <span class="a-icon-alt" title="5,0 su 5 stelle"></span>
          </i>
          <a data-hook="review-title">Ottimo</a>
          <span data-hook="review-body">Molto utile.</span>
          <span data-hook="review-date">Recensito in Italia il 9 settembre 2026</span>
          <span data-hook="avp-badge-linkless">Acquisto verificato</span>
        </div>
      `)
    );
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        querySelectorAll: <T extends FakeReviewElement>(sel: string) => root.querySelectorAll<T>(sel)
      }
    });

    const rawCards = extractRawReviewCards();
    const mapped = rawCards.map(mapRawReviewCard);
    expect(mapped).toEqual([
      {
        externalReviewId: "R_AVP_1",
        rating: 4.5,
        title: "Muy bueno",
        body: "Funciona perfecto.",
        reviewDate: "2026-09-14",
        reviewerName: null,
        variant: null,
        verifiedPurchase: true,
        helpfulVotes: 1
      },
      {
        externalReviewId: "R_AVP_2",
        rating: 5,
        title: "Ottimo",
        body: "Molto utile.",
        reviewDate: "2026-09-09",
        reviewerName: null,
        variant: null,
        verifiedPurchase: true,
        helpfulVotes: null
      }
    ]);
  });
});
