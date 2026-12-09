// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { detectLocale, getLocale, LOCALE_STORAGE_KEY } from "./locale";
import { adoptUserLocale, chooseLocale, initMessages, messageStore } from "./messages";

describe("idioma de la web", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await initMessages("es");
  });

  it("RF-NUC-12 (idioma en la web): elegir un idioma cambia los textos sin recargar y se recuerda en este navegador", async () => {
    const seen: string[] = [];
    const unsubscribe = messageStore.subscribe(() => seen.push(messageStore.get().locale));
    await chooseLocale("gl");
    unsubscribe();
    expect(seen).toEqual(["gl"]);
    expect(getLocale()).toBe("gl");
    expect(document.documentElement.lang).toBe("gl");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("gl");
    // Los textos son los del idioma nuevo, y lo que le falta recurre a `es`.
    const core = messageStore.get().messages["core"] as Record<string, Record<string, string>>;
    expect(core["account"]?.["title"]).toBe("A miña conta");
    expect(core["account"]?.["passwordTitle"]).toBe("Cambiar la contraseña");
    // Al volver a abrir la página sin sesión, manda lo elegido aquí.
    expect(detectLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY), ["es-ES"])).toBe("gl");
  });

  it("RF-NUC-12 (idioma en la web): con sesión manda el idioma de la cuenta, por delante del guardado en el navegador", async () => {
    await chooseLocale("gl");
    await adoptUserLocale("en");
    expect(getLocale()).toBe("en");
    expect(messageStore.get().locale).toBe("en");
    // Adoptar el idioma de la cuenta no pisa la preferencia del navegador.
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("gl");
    // Una cuenta sin idioma, o con uno que fogarr no tiene, no cambia nada.
    for (const value of [null, undefined, "", "fr", "es-ES"]) {
      await adoptUserLocale(value);
      expect(getLocale()).toBe("en");
    }
  });
});
