import { describe, expect, it } from "vitest";
import { cleanText, isSingleEmoji, normalizeText, truncate } from "./text";

describe("text", () => {
  it("normaliza para comparar", () => {
    expect(normalizeText("  Súper   MERCADO ")).toBe("super mercado");
    expect(normalizeText("Niño")).toBe("nino");
  });

  it("limpia espacios sin tocar las tildes", () => {
    expect(cleanText("  Revisión   anual ")).toBe("Revisión anual");
  });

  it("trunca con puntos suspensivos", () => {
    expect(truncate("Mantenimiento", 5)).toBe("Mant…");
    expect(truncate("Casa", 10)).toBe("Casa");
  });

  it("reconoce un único emoji, con sus modificadores, y nada más", () => {
    for (const emoji of ["😀", "🦊", "👩🏽‍🚀", "🏳️‍🌈", "🇪🇸", "❤️", "🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}"]) {
      expect(isSingleEmoji(emoji), emoji).toBe(true);
    }
    for (const other of ["", "a", "Ana", "7", "#", "😀😀", "😀 ", "🦊a", "https://otra.web/a.png", "att_123", "<img>", "javascript:alert(1)", "\u200D", "🇪"]) {
      expect(isSingleEmoji(other), JSON.stringify(other)).toBe(false);
    }
  });
});
