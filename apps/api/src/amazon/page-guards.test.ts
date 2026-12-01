import { describe, expect, it } from "vitest";
import { isAmazonBlockedText, isAmazonBlockedTitle, isAmazonRobotCheckText } from "./page-guards.js";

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

  it.each(["Amazon.com: Ice Makers", "Amazon Best Sellers: Best Ice Makers"])("does not flag: %s", (title) => {
    expect(isAmazonBlockedTitle(title)).toBe(false);
  });
});
