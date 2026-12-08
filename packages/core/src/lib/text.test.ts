import { describe, expect, it } from "vitest";
import { cleanText, normalizeText, truncate } from "./text";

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
});
