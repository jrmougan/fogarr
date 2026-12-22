import { describe, expect, it } from "vitest";
import { mergeSettings, PETS_DEFAULT_SETTINGS, resolveSettings } from "./settings";

describe("ajustes de Mascotas", () => {
  it("RF-MAS-34: sin nada guardado valen los de por defecto, sin plantillas", () => {
    expect(resolveSettings({})).toEqual(PETS_DEFAULT_SETTINGS);
    expect(PETS_DEFAULT_SETTINGS.templateSet).toBe("none");
  });

  it("RF-MAS-34: un valor guardado que no cumple el esquema se ignora y los demás se conservan", () => {
    const settings = resolveSettings({ identificationRequiredSpecies: ["dog"], weightUnit: "arrobas", defaultLeadTimeDays: [-1], birthdayReminders: false, desconocido: 1 });
    expect(settings).toEqual({ ...PETS_DEFAULT_SETTINGS, identificationRequiredSpecies: ["dog"], birthdayReminders: false });
  });

  it("RF-MAS-34: cambia solo lo enviado, también a una lista vacía o a `false`", () => {
    const next = mergeSettings(PETS_DEFAULT_SETTINGS, { identificationRequiredSpecies: [], createExpenseByDefault: false, regionNote: undefined });
    expect(next).toEqual({ ...PETS_DEFAULT_SETTINGS, identificationRequiredSpecies: [], createExpenseByDefault: false });
  });
});
