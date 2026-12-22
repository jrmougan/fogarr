import { describe, expect, it } from "vitest";
import { isSuspiciousVin, normalizeVin } from "../vin";
import { typeDefaults } from "../vehicle-type-defaults";
import { countryProfile, defaultCountryProfile } from "./index";

const es = countryProfile("ES");
const suggest = (type: string, firstRegistrationDate: string | null, today: string, lastInspectionDate: string | null = null) => es.suggestInspection({ type, firstRegistrationDate, lastInspectionDate, today });

describe("perfil de país", () => {
  it("RF-VEH-20 a: un turismo matriculado el 10-05-2023 sin inspecciones pasa la primera el 10-05-2027", () => {
    expect(suggest("CAR", "2023-05-10", "2026-12-21")).toBe("2027-05-10");
  });

  it("RF-VEH-20: después, cada dos años hasta los diez y cada año a partir de ahí", () => {
    expect(suggest("CAR", "2020-05-10", "2026-12-21", "2024-05-08")).toBe("2026-05-08");
    expect(suggest("CAR", "2010-05-10", "2026-12-21", "2026-05-08")).toBe("2027-05-08");
    expect(suggest("CAR", "2010-05-10", "2026-12-21")).toBe("2027-05-10");
  });

  it("RF-VEH-20: una inspección voluntaria antes de la primera obligatoria no la adelanta", () => {
    expect(suggest("CAR", "2023-05-10", "2024-01-01", "2024-01-01")).toBe("2027-05-10");
  });

  it("RF-VEH-20 e: pasarla en los 30 días anteriores al vencimiento conserva la fecha; antes, o si es la primera, cuenta desde ese día", () => {
    const after = (lastInspectionDate: string, previousValidUntil: string | null, firstRegistrationDate = "2016-05-10") => es.suggestInspection({ type: "CAR", firstRegistrationDate, lastInspectionDate, previousValidUntil, today: lastInspectionDate });
    expect(after("2022-04-10", "2022-05-10")).toBe("2024-05-10");
    expect(after("2022-04-09", "2022-05-10")).toBe("2024-04-09");
    expect(after("2022-05-11", "2022-05-10")).toBe("2024-05-11");
    // La validez nueva empieza el día en que cumple diez años: ya es anual.
    expect(after("2026-04-20", "2026-05-10")).toBe("2027-05-10");
    expect(after("2024-05-01", "2024-05-10", "2020-05-10")).toBe("2026-05-01");
  });

  it("RF-VEH-20: ciclomotores, motos y furgonetas según el artículo 6.1; un remolque no tiene sugerencia", () => {
    expect([suggest("MOPED", "2025-03-01", "2026-01-01"), suggest("MOTORCYCLE", "2025-03-01", "2026-01-01"), suggest("VAN", "2025-03-01", "2026-01-01"), suggest("MOTORHOME", "2025-03-01", "2026-01-01")]).toEqual(["2028-03-01", "2029-03-01", "2027-03-01", "2029-03-01"]);
    const van = (inspected: string) => suggest("VAN", "2016-03-01", inspected, inspected);
    expect([van("2018-03-01"), van("2022-03-01"), van("2025-03-01"), van("2026-03-01")]).toEqual(["2020-03-01", "2023-03-01", "2026-03-01", "2026-09-01"]);
    expect(suggest("TRAILER", "2020-03-01", "2026-01-01")).toBeNull();
  });

  it("RF-VEH-20 c: con perfil genérico, sin matriculación o en una bicicleta no hay sugerencia", () => {
    expect(countryProfile("GENERIC").suggestInspection({ type: "CAR", firstRegistrationDate: "2020-01-01", lastInspectionDate: null, today: "2026-01-01" })).toBeNull();
    expect(suggest("CAR", null, "2026-01-01")).toBeNull();
    expect(suggest("BICYCLE", "2020-01-01", "2026-01-01")).toBeNull();
  });

  it("RF-VEH-26 a, b y c: distintivos y matrículas habituales solo en España; un perfil desconocido es el genérico", () => {
    expect(es.environmentalLabels).toHaveLength(5);
    expect(countryProfile("PT").environmentalLabels).toEqual([]);
    expect(["1234BCD", "C1234BCD", "C1234AB", "1234ABC"].map(es.isUsualPlate)).toEqual([true, true, true, false]);
    expect(defaultCountryProfile("Atlantic/Canary")).toBe("ES");
    expect(defaultCountryProfile("Europe/Lisbon")).toBe("GENERIC");
  });

  it("RF-VEH-26b: distintivo orientativo por combustible y fecha; en un híbrido enchufable no se propone", () => {
    const label = (fuelType: string, firstRegistrationDate: string | null) => es.suggestEnvironmentalLabel({ fuelType, firstRegistrationDate });
    expect([label("ELECTRIC", null), label("HYBRID_GASOLINE", null), label("GASOLINE", "2006-01-01"), label("DIESEL", "2015-08-31"), label("DIESEL", "2005-12-31")]).toEqual(["0", "ECO", "C", "B", "NONE"]);
    expect(label("PLUGIN_HYBRID_GASOLINE", "2024-01-01")).toBeNull();
  });

  it("RF-VEH-01 d: un bastidor de 17 caracteres con I, O o Q es sospechoso; con otra longitud es un número de serie", () => {
    expect(normalizeVin(" vssz zz1o ")).toBe("VSSZZZ1O");
    expect(isSuspiciousVin("VSSZZZ5FZJR00000O")).toBe(true);
    expect(isSuspiciousVin("VSSZZZ5FZJR000001")).toBe(false);
    expect(isSuspiciousVin("BICI-O")).toBe(false);
  });

  it("RF-VEH-02 a y c: una bicicleta no lleva nada; una eléctrica nace con ese combustible", () => {
    expect(typeDefaults("BICYCLE")).toMatchObject({ fuelType: "NONE", tracksOdometer: false, tracksEnergy: false, hasInspection: false, hasInsurance: false, hasTax: false });
    expect([typeDefaults("EBIKE").fuelType, typeDefaults("KICK_SCOOTER").fuelType]).toEqual(["ELECTRIC", "ELECTRIC"]);
    expect(typeDefaults("HOVERCRAFT")).toEqual(typeDefaults("OTHER"));
  });
});
