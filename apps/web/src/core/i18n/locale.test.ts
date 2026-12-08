import { describe, expect, it } from "vitest";
import { TRANSLATED_LOCALES } from "@fogarr/core/i18n";
import { detectLocale } from "./locale";

describe("detectLocale", () => {
  it("respeta el idioma que el usuario eligió en este navegador, aunque esté a medias", () => {
    expect(detectLocale("en", ["es-ES"])).toBe("en");
    expect(detectLocale("gl", [])).toBe("gl");
  });

  it("del navegador solo adopta idiomas traducidos por completo: no mezcla idiomas", () => {
    expect(detectLocale(null, ["es-ES", "en"])).toBe("es");
    for (const browser of ["en-US", "gl-ES"]) {
      const expected = TRANSLATED_LOCALES.some((locale) => browser.startsWith(locale)) ? browser.slice(0, 2) : "es";
      expect(detectLocale(null, [browser])).toBe(expected);
    }
    expect(detectLocale("no-es-un-idioma", ["fr-FR"])).toBe("es");
  });
});
