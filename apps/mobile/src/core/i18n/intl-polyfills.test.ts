import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createTranslator } from "use-intl/core";
import { LOCALES, type Locale } from "@fogarr/core/i18n";
import { moduleMessages } from "@/modules/messages";
import { buildMessages } from "./messages";

// Hermes (el motor de la aplicación) no tiene estas piezas de `Intl`; Node sí. Las pruebas las
// quitan para formatear en las mismas condiciones que en el móvil.
const MISSING_IN_HERMES = ["PluralRules", "Locale", "RelativeTimeFormat", "ListFormat", "DisplayNames", "Segmenter"] as const;
const intl = Intl as unknown as Record<string, unknown>;
let saved: Record<string, unknown> = {};

beforeEach(() => {
  saved = Object.fromEntries(MISSING_IN_HERMES.map((name) => [name, intl[name]]));
  for (const name of MISSING_IN_HERMES) delete intl[name];
});

afterEach(() => {
  for (const name of MISSING_IN_HERMES) {
    Object.defineProperty(Intl, name, { value: saved[name], writable: true, configurable: true, enumerable: false });
  }
});

/** Formatea una clave como la pinta la aplicación; los errores se devuelven en vez de avisar. */
function format(locale: Locale, key: string, values: Record<string, number>) {
  const errors: string[] = [];
  const t = createTranslator({
    locale,
    messages: buildMessages(locale, moduleMessages),
    onError: (error) => errors.push(error.code),
    getMessageFallback: ({ key: fallback }) => fallback,
  });
  return { text: t(key as never, values as never), errors };
}

describe("Intl en Hermes: plurales ICU", () => {
  it("sin el polyfill, un plural falla y se pinta la clave (lo que pasaba en el simulador)", () => {
    const { text, errors } = format("es", "core.household.memberCount", { count: 2 });
    expect(errors).toContain("FORMATTING_ERROR");
    expect(text).toBe("core.household.memberCount");
  });

  it("el proveedor de i18n carga el polyfill antes que nada", () => {
    jest.isolateModules(() => {
      require("./provider");
    });
    expect(typeof Intl.PluralRules).toBe("function");
    expect(format("es", "core.household.memberCount", { count: 1 })).toEqual({ text: "1 miembro", errors: [] });
    expect(format("es", "core.household.memberCount", { count: 3 })).toEqual({ text: "3 miembros", errors: [] });
  });

  it.each(LOCALES)("formatea los plurales en «%s» sin errores", (locale) => {
    jest.isolateModules(() => {
      require("./intl-polyfills");
    });
    const one = format(locale, "core.household.memberCount", { count: 1 });
    const many = format(locale, "core.household.memberCount", { count: 5 });
    expect(one.errors).toEqual([]);
    expect(many.errors).toEqual([]);
    expect(one.text).toMatch(/^1 \S+$/);
    expect(many.text).toMatch(/^5 \S+$/);
    expect(one.text).not.toBe(many.text);
  });
});
