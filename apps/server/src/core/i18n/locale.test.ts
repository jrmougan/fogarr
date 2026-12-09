import { describe, expect, it } from "vitest";
import { parseAcceptLanguage, pickLocale } from "./locale";
import { createTranslatorFactory, loadMessages, lookupMessage } from "./messages";

describe("pickLocale", () => {
  it("ordena Accept-Language por calidad", () => {
    expect(parseAcceptLanguage("en;q=0.5, gl-ES, es;q=0.8")).toEqual(["gl-ES", "es", "en"]);
  });

  it("usuario → Accept-Language → por defecto", () => {
    expect(pickLocale({ userLocale: "en", acceptLanguage: "gl", fallback: "es" })).toBe("en");
    expect(pickLocale({ acceptLanguage: "gl-ES, en;q=0.5", fallback: "es" })).toBe("gl");
    expect(pickLocale({ acceptLanguage: "fr, en;q=0.7", fallback: "es" })).toBe("en");
    expect(pickLocale({ acceptLanguage: "fr", fallback: "es" })).toBe("es");
  });
});

describe("loadMessages", () => {
  const loaders = {
    expenses: async (locale: string) => (locale === "es" ? { expenses: { a: "Gasto", b: "Reparto" } } : { expenses: { a: "Expense" } }),
    lists: async () => ({}),
    pets: async () => ({}),
    vehicles: async () => ({}),
    maintenance: async () => ({}),
  };

  it("fusiona núcleo y módulos y recurre a `es` para las claves que faltan", async () => {
    const messages = await loadMessages("en", loaders);
    expect(lookupMessage(messages, "expenses.a")).toBe("Expense");
    expect(lookupMessage(messages, "expenses.b")).toBe("Reparto");
    expect(lookupMessage(messages, "common.retry")).toBe("Retry");
    expect(lookupMessage(messages, "core.setup.title")).toBe("Instalación de fogarr");
    expect(lookupMessage(messages, "no.existe")).toBe("no.existe");
  });

  it("el traductor del servidor formatea ICU con use-intl/core y devuelve la clave si falta", async () => {
    const translator = await createTranslatorFactory(loaders);
    expect(translator("es")("core.module.placeholderTitle", { name: "Gastos" })).toBe("Gastos: en construcción");
    expect(translator("en")("expenses.b")).toBe("Reparto");
    expect(translator("gl")("no.existe")).toBe("no.existe");
  });
});
