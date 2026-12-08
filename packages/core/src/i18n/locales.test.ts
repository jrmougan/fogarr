import { describe, expect, it } from "vitest";
import { DEFAULT_LOCALE, LOCALES, resolveLocale, TRANSLATED_LOCALES } from "./locales";

describe("resolveLocale", () => {
  it("devuelve el primer idioma de fogarr de la lista de preferencias", () => {
    expect(resolveLocale(["fr-FR", "gl-ES", "en"])).toBe("gl");
    expect(resolveLocale([null, undefined, "EN_us"])).toBe("en");
    expect(resolveLocale(["fr", "de"])).toBe(DEFAULT_LOCALE);
    expect(resolveLocale([], "gl")).toBe("gl");
  });

  it("con una lista de admitidos, ignora los idiomas que no están en ella", () => {
    expect(resolveLocale(["en-US", "gl"], "es", ["es"])).toBe("es");
    expect(resolveLocale(["en-US", "gl"], "es", ["es", "gl"])).toBe("gl");
  });
});

describe("TRANSLATED_LOCALES", () => {
  it("contiene siempre el idioma por defecto y solo idiomas de fogarr", () => {
    expect(TRANSLATED_LOCALES).toContain(DEFAULT_LOCALE);
    for (const locale of TRANSLATED_LOCALES) expect(LOCALES).toContain(locale);
  });
});
