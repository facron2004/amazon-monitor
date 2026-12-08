import { afterEach, describe, expect, it } from "vitest";
import { extractStorePageBrand } from "./store-brand-parser.js";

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
  const root: FakeNode = { tagName: "html", attrs: {}, children: [], parent: null, textParts: [] };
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

  get content(): string {
    return this.node.attrs.content ?? "";
  }

  get textContent(): string {
    if (this.node.tagName === "#text") return this.node.textParts.join("");
    return this.node.children.map((child) => new FakeElement(child).textContent).join("");
  }

  getAttribute(name: string): string | null {
    const key = name.toLowerCase();
    return Object.prototype.hasOwnProperty.call(this.node.attrs, key) ? this.node.attrs[key] : null;
  }

  matches(selectorList: string): boolean {
    return selectorList.split(",").some((sel) => matchesComplex(this.node, sel.trim()));
  }

  querySelector<T extends FakeElement = FakeElement>(selectorList: string): T | null {
    return (this.querySelectorAll<T>(selectorList)[0] ?? null) as T | null;
  }

  querySelectorAll<T extends FakeElement = FakeElement>(selectorList: string): T[] {
    const selectors = selectorList.split(",").map((s) => s.trim()).filter(Boolean);
    const matchedNodes: FakeNode[] = [];
    const seen = new Set<FakeNode>();
    const walk = (node: FakeNode) => {
      for (const child of node.children) {
        if (child.tagName === "#text") continue;
        if (selectors.some((sel) => matchesComplex(child, sel)) && !seen.has(child)) {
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

function matchesComplex(node: FakeNode, selector: string): boolean {
  const tokens = selector.trim().split(/\s+/);
  const matchFrom = (nodePtr: FakeNode | null, tokenIdx: number): boolean => {
    if (!nodePtr || nodePtr.tagName === "#text") return false;
    if (!matchesCompound(nodePtr, tokens[tokenIdx])) return false;
    if (tokenIdx === 0) return true;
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
    if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      if (end === -1) return false;
      const expr = rest.slice(1, end).trim();
      const attrMatch = /^([A-Za-z0-9_-]+)\s*(?:([*^$]?=)\s*(?:"([^"]*)"|'([^']*)'))?$/.exec(expr);
      if (!attrMatch) return false;
      const attrName = attrMatch[1].toLowerCase();
      const hasAttr = Object.prototype.hasOwnProperty.call(node.attrs, attrName);
      if (!hasAttr) return false;
      if (attrMatch[2]) {
        const actual = node.attrs[attrName] ?? "";
        const expected = attrMatch[3] ?? attrMatch[4] ?? "";
        if (attrMatch[2] === "=" && actual !== expected) return false;
        if (attrMatch[2] === "*=" && !actual.includes(expected)) return false;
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

function setDom(html: string, title = ""): void {
  const root = new FakeElement(buildFakeDom(html));
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      title,
      querySelector: <T extends FakeElement>(sel: string) => root.querySelector<T>(sel),
      querySelectorAll: <T extends FakeElement>(sel: string) => root.querySelectorAll<T>(sel)
    }
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "document");
});

describe("extractStorePageBrand", () => {
  it.each([
    ["Robot Check", "<main><h1>Enter the characters you see below</h1></main>"],
    ["Sorry! Something went wrong!", "<main><h1>Something went wrong</h1></main>"],
    ["Page Not Found", "<main><h1>Looking for something?</h1></main>"],
    ["Amazon Sign-In", '<form name="signIn"><input id="ap_email"></form>'],
    ["Roboterprüfung", "<h1>Geben Sie die Zeichen ein</h1>"],
    ["Amazonサインイン", "<main><h1>サインイン</h1></main>"],
    ["Storefront", '<form action="/errors/validateCaptcha"><input id="captchacharacters"></form>']
  ])("rejects Amazon block, error, or sign-in title/DOM: %s", (title, bodyHtml) => {
    setDom(bodyHtml, title);
    expect(extractStorePageBrand()).toBeNull();
  });

  it("extracts localized store brands and skips generic weak headings", () => {
    setDom('<main><h1>Generic</h1></main><meta property="og:site_name" content="EUHOMY" />', "Besuchen Sie den EUHOMY-Store");
    expect(extractStorePageBrand()).toBe("EUHOMY");

    setDom("<main><h1>Boutique officielle Silonn</h1></main>", "Silonn sur Amazon.fr");
    expect(extractStorePageBrand()).toBe("Silonn");

    setDom("<main><h1>アイリスオーヤマ公式ストア</h1></main>", "Amazon.co.jp: アイリスオーヤマ");
    expect(extractStorePageBrand()).toBe("アイリスオーヤマ");
  });
});
