import { describe, expect, it } from "vitest";
import { LOCALES } from "../i18n/locales";
import { emailSchema, SETUP_LOCALES, setupRunInputSchema } from "./schemas";

describe("esquemas del asistente", () => {
  const input = {
    name: "Ana",
    email: "  Ana@Fogarr.Test ",
    password: "0123456789",
    household: { name: "Casa", timezone: "Europe/Madrid", currency: "EUR", locale: "es" },
  };

  it("los idiomas del asistente son los de fogarr", () => {
    expect([...SETUP_LOCALES]).toEqual([...LOCALES]);
  });

  it("el correo se normaliza a minúsculas y sin espacios", () => {
    expect(emailSchema.parse("  Ana@Fogarr.Test ")).toBe("ana@fogarr.test");
    expect(setupRunInputSchema.parse(input).email).toBe("ana@fogarr.test");
    expect(emailSchema.safeParse("no-es-un-correo").success).toBe(false);
  });

  it("RF-NUC-02 (a): la contraseña tiene al menos 10 caracteres", () => {
    expect(setupRunInputSchema.safeParse(input).success).toBe(true);
    expect(setupRunInputSchema.safeParse({ ...input, password: "012345678" }).success).toBe(false);
  });
});
