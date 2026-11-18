import { describe, expect, it } from "vitest";
import { isAmazonBlockedText } from "./page-guards.js";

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
      "あなたはロボットではありませんか？",
      "自動アクセスが検出されました",
      "申し訳ございませんが、このページはご覧いただけません"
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
