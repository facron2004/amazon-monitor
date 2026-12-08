import { describe, expect, it } from "vitest";
import type { Page } from "playwright";
import {
  AmazonSignInWallError,
  AmazonThrottleError,
  assertCategoryNotBlocked,
  assertNotBlocked,
  assertResponseNotThrottled,
  isAmazonBlockedText,
  isAmazonBlockedTitle,
  isAmazonMissingPageText,
  isAmazonRobotCheckText,
  isAmazonSignInUrl,
  isAmazonTemporaryErrorText,
  passRobotCheckGate,
  waitForBestSellerCards
} from "./page-guards.js";

/**
 * Localized CAPTCHA / soft-block pages must be detected as blocks — otherwise
 * they fall through as "no review cards", get retried (hammering the page) and
 * bypass the pipeline's per-product cooldown + circuit breaker.
 */
describe("isAmazonBlockedText", () => {
  describe("English blocks", () => {
    it.each([
      "Enter the characters you see below",
      "Type the characters you see in this image",
      "Make sure you're not a robot",
      "Automated access has been detected",
      "Click the button below to continue shopping",
      "Sorry, you are not allowed to see this page"
    ])("detects: %s", (text) => {
      expect(isAmazonBlockedText(text)).toBe(true);
    });
  });

  describe("localized CAPTCHA / soft blocks", () => {
    it.each([
      // German
      "Geben Sie die unten angezeigten Zeichen ein",
      "Sind Sie ein Roboter?",
      "Automatisierter Zugriff wurde erkannt",
      "Entschuldigung, Sie dürfen diese Seite nicht ansehen",
      // French
      "Saisissez les caractères ci-dessous",
      "Vous n'êtes pas un robot",
      "Accès automatisé détecté",
      "Désolé, vous n'êtes pas autorisé à voir cette page",
      // Spanish
      "Introduce los caracteres que ves abajo",
      "Ingrese los caracteres de la imagen",
      "No eres un robot",
      "Acceso automatizado detectado",
      "Lo sentimos, no tienes permiso para ver esta página",
      // Italian
      "Inserisci i caratteri che vedi sotto",
      "Non sei un robot",
      "Accesso automatizzato rilevato",
      "Siamo spiacenti, non è consentito visualizzare questa pagina",
      // Japanese
      "下の文字を入力してください",
      "あなたはロボットではありませんか",
      "自動アクセスが検出されました",
      "申し訳ございません。このページはご覧いただけません"
    ])("detects: %s", (text) => {
      expect(isAmazonBlockedText(text)).toBe(true);
    });
  });

  it.each([
    "",
    "Reviewed in the United States on March 14, 2026",
    "Great product, works exactly as described.",
    "4.5 out of 5 stars",
    "Add to Cart",
    "Your Shopping Cart is empty"
  ])("does not flag normal page text: %s", (text) => {
    expect(isAmazonBlockedText(text)).toBe(false);
  });
});

/**
 * The checkbox gate ("Check the box to continue." / "I am human") is a newer
 * Amazon challenge that shares no wording with the classic captcha page. It was
 * a real production failure mode: the gate read as a slow page, so each attempt
 * waited out the full navigation timeout and the job died at the worker
 * deadline with all scraped data discarded.
 */
describe("isAmazonRobotCheckText", () => {
  it("detects the observed English checkbox gate", () => {
    const bodyText = [
      "Deliver to Portland 97201",
      "Check the box to continue.",
      "☐ I am human",
      "Continue shopping",
      "Conditions of Use Privacy Policy"
    ].join("\n");

    expect(isAmazonRobotCheckText(bodyText)).toBe(true);
    expect(isAmazonBlockedText(bodyText)).toBe(true);
  });

  it("detects the gate phrase on its own, without the surrounding chrome", () => {
    expect(isAmazonRobotCheckText("Check the box to continue.")).toBe(true);
  });

  it("accepts a localized gate phrase", () => {
    expect(isAmazonRobotCheckText("Cochez la case pour continuer")).toBe(true);
    expect(isAmazonRobotCheckText("Aktivieren Sie das Kontrollkästchen, um fortzufahren")).toBe(true);
  });

  it("requires both human and continue labels when the gate phrase is absent", () => {
    expect(isAmazonRobotCheckText("I am human\nContinue shopping")).toBe(true);
    // A single label is not enough — ordinary copy must never be flagged.
    expect(isAmazonRobotCheckText("I am human and I like ice makers")).toBe(false);
    expect(isAmazonRobotCheckText("Continue shopping")).toBe(false);
  });
});

describe("isAmazonBlockedTitle", () => {
  it.each(["Amazon.com: Robot Check", "Bot cannot access this page", "Are you a human?"])("detects: %s", (title) => {
    expect(isAmazonBlockedTitle(title)).toBe(true);
  });

  it.each(["Amazon.com: Ice Makers", "Amazon Best Sellers: Best Ice Makers", "Sorry, something went wrong"])(
    "does not flag: %s",
    (title) => {
      expect(isAmazonBlockedTitle(title)).toBe(false);
    }
  );
});

describe("isAmazonTemporaryErrorText", () => {
  it.each([
    "Sorry! Something went wrong!",
    "Sorry, something went wrong",
    "Something went wrong on our end",
    "Tut uns leid! Es ist ein Fehler aufgetreten",
    "Auf unserer Seite ist etwas schiefgelaufen",
    "Désolé ! Un problème est survenu",
    "Un problème est survenu de notre côté",
    "¡Lo sentimos! Algo salió mal",
    "Algo salió mal de nuestro lado",
    "Siamo spiacenti! Si è verificato un errore",
    "ご迷惑をおかけしています",
    "当サイト側で問題が発生しました"
  ])("detects localized temporary error: %s", (text) => {
    expect(isAmazonTemporaryErrorText(text)).toBe(true);
  });

  it("ignores normal product copy", () => {
    expect(isAmazonTemporaryErrorText("Ice Maker Countertop 26 lbs/day")).toBe(false);
  });
});

describe("isAmazonMissingPageText", () => {
  it.each([
    "We couldn't find that page",
    "Page Not Found",
    "Wir konnten diese Seite leider nicht finden",
    "Seite nicht gefunden",
    "Nous n'avons pas pu trouver cette page",
    "Page introuvable",
    "No pudimos encontrar esa página",
    "Página no encontrada",
    "Non siamo riusciti a trovare questa pagina",
    "Pagina non trovata",
    "お探しのページが見つかりません",
    "ページが見つかりません"
  ])("detects localized missing page: %s", (text) => {
    expect(isAmazonMissingPageText(text)).toBe(true);
  });
});

describe("assertResponseNotThrottled", () => {
  it("ignores null or 200 responses", async () => {
    await expect(assertResponseNotThrottled(null, "test", "Search")).resolves.toBeUndefined();
    await expect(
      assertResponseNotThrottled(
        { status: () => 200, headers: () => ({}) } as unknown as Parameters<typeof assertResponseNotThrottled>[0],
        "test",
        "Search"
      )
    ).resolves.toBeUndefined();
  });

  it("throws AmazonThrottleError with parsed Retry-After for 429 and 503", async () => {
    const res429 = {
      status: () => 429,
      headerValue: async (name: string) => (name === "retry-after" ? "45" : null)
    } as unknown as Parameters<typeof assertResponseNotThrottled>[0];
    await expect(assertResponseNotThrottled(res429, '"ice maker" page 1', "Search")).rejects.toMatchObject({
      name: "AmazonThrottleError",
      httpStatus: 429,
      retryAfterMs: 45_000
    });

    const res503 = {
      status: () => 503,
      headers: () => ({})
    } as unknown as Parameters<typeof assertResponseNotThrottled>[0];
    const err = await assertResponseNotThrottled(res503, "ASIN B0123", "Review").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AmazonThrottleError);
    expect((err as AmazonThrottleError).httpStatus).toBe(503);
    expect((err as AmazonThrottleError).retryAfterMs).toBeUndefined();
  });

  it("throws canonical block error for HTTP 403", async () => {
    const res403 = {
      status: () => 403,
      headers: () => ({})
    } as unknown as Parameters<typeof assertResponseNotThrottled>[0];
    await expect(
      assertResponseNotThrottled(res403, '"ice maker" page 1', "Search", async () => "shot.png")
    ).rejects.toThrow(/Amazon blocked search collection.*HTTP 403.*shot\.png/);
  });
});

describe("sign-in wall and timeout guard checks", () => {
  it("detects /ap/signin URLs", () => {
    expect(isAmazonSignInUrl("https://www.amazon.com/ap/signin?openid.return_to=%2Fdp%2FB0123")).toBe(true);
    expect(isAmazonSignInUrl("https://www.amazon.com/dp/B0123")).toBe(false);
  });

  it("throws AmazonSignInWallError when redirected to /ap/signin or sign-in form appears", async () => {
    const page = {
      url: () => "https://www.amazon.com/ap/signin?foo=1",
      title: async () => "Amazon Sign-In",
      locator: () => ({
        innerText: async () => "Sign in",
        count: async () => 0
      }),
      screenshot: async () => undefined
    } as unknown as Page;

    const keyword = { id: 1, orgId: 1, keyword: "ice maker", marketplace: "amazon.com" } as unknown as Parameters<
      typeof assertNotBlocked
    >[1];
    await expect(assertNotBlocked(page, keyword, 1, "2026-12-07")).rejects.toBeInstanceOf(AmazonSignInWallError);

    const domSignInPage = {
      url: () => "https://www.amazon.com/product-reviews/B0123",
      title: async () => "Amazon.com",
      locator: (selector: string) => ({
        innerText: async () => "Email or mobile phone number",
        count: async () => (selector.includes("signIn") ? 1 : 0)
      }),
      screenshot: async () => undefined
    } as unknown as Page;
    await expect(assertNotBlocked(domSignInPage, keyword, 1, "2026-12-07")).rejects.toBeInstanceOf(AmazonSignInWallError);
  });

  it("re-checks assertCategoryNotBlocked when waitForBestSellerCards times out", async () => {
    const category = { id: 1, orgId: 1, name: "Ice Makers", marketplace: "amazon.com" } as unknown as Parameters<
      typeof assertCategoryNotBlocked
    >[1];
    const softBlockedPage = {
      url: () => "https://www.amazon.com/gp/bestsellers",
      title: async () => "Amazon.de",
      locator: (selector: string) => ({
        count: async () => 0,
        innerText: async () => (selector === "body" ? "Check the box to continue.\nI am human\nContinue shopping" : "")
      }),
      waitForTimeout: async () => undefined,
      screenshot: async () => undefined
    } as unknown as Page;

    await expect(waitForBestSellerCards(softBlockedPage, category, 1, "2026-12-07", 0)).rejects.toThrow(
      /Amazon blocked category collection/
    );
  });
});

/**
 * The "Check the box to continue" gate is a plain form, so it is passed in
 * place instead of being retried. These stubs model the only two signals the
 * code uses: the checkbox exists, and it is gone after a successful submit.
 */
describe("passRobotCheckGate", () => {
  interface GateState {
    present: boolean;
    failClick?: boolean;
  }

  function fakeGatePage(state: GateState): Page {
    const locator = (selector: string) => ({
      count: async () => (state.present && selector === "#continueCheck" ? 1 : 0),
      check: async () => {
        if (state.failClick) throw new Error("element is detached");
      },
      click: async () => {
        if (state.failClick) throw new Error("element is detached");
        state.present = false;
      }
    });
    return { locator, waitForTimeout: async () => undefined } as unknown as Page;
  }

  it("does nothing when the gate is absent", async () => {
    expect(await passRobotCheckGate(fakeGatePage({ present: false }))).toBe(false);
  });

  it("returns true once ticking and submitting clears the gate", async () => {
    expect(await passRobotCheckGate(fakeGatePage({ present: true }))).toBe(true);
  });

  it("returns false when the click fails", async () => {
    expect(await passRobotCheckGate(fakeGatePage({ present: true, failClick: true }))).toBe(false);
  });
});
