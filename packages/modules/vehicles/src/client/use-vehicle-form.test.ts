import { describe, expect, it } from "vitest";
import { createVehicleSchema, updateVehicleSchema, type VehicleDetail } from "../domain/types";
import { draftPlans, draftSections, newVehicleDraft, setPrimaryDriver, toggleDriver, vehicleCreateInput, vehicleDraftProblem, vehicleDraftSuggestions, vehicleDraftWarnings, vehicleToDraft, vehicleUpdateInput, type VehicleDraft } from "./use-vehicle-form";

const TODAY = "2026-12-22";
const draft = (patch: Partial<VehicleDraft> = {}): VehicleDraft => ({ ...newVehicleDraft(), name: "León", ...patch });
const saved = {
  id: "v1", type: "CAR", name: "León", make: "Seat", model: null, trim: null, modelYear: 2023, plate: "1234BCD", vin: null, fuelType: "GASOLINE", firstRegistrationDate: "2023-05-10", nextInspectionDate: null, environmentalLabel: "C", color: null,
  displacementCc: null, powerKw: 110, fiscalHorsepower: 11.64, tankCapacityMl: 50_000, batteryCapacityWh: null, homeElectricityPriceMillis: null, quickFacts: { tyreSizeFront: "205/55 R16", oilCapacityMl: 4_300 }, estimatedAnnualKm: 12_000,
  isInspectionExempt: false, ownershipKind: "OWNED", purchaseDate: null, purchasePriceCents: 1_850_050, purchaseOdometerKm: null, estimatedValueCents: null, estimatedValueDate: null, isTaxExempt: false, notes: null, photoAttachmentId: null, drivers: [], tracksOdometer: true, tracksEnergy: true, hasInspection: true, hasInsurance: true, hasTax: true,
} as unknown as VehicleDetail;

describe("formulario de la ficha", () => {
  it("RF-VEH-01 a: bastan tipo y nombre", () => {
    expect(vehicleDraftProblem(draft({ name: " " }))).toBe("name");
    expect(vehicleDraftProblem(draft())).toBeNull();
    expect(vehicleCreateInput(draft())).toEqual({ type: "CAR", name: "León", fuelType: "GASOLINE", ownershipKind: "OWNED" });
  });

  it("RF-VEH-01 b (alta): normaliza la matrícula y envía números enteros que el contrato acepta", () => {
    const input = vehicleCreateInput(draft({ plate: "1234-bcd", modelYear: "2023", fiscalHorsepower: "11,64", tankCapacity: "50", purchasePrice: "18500,5", currentOdometer: "61.200", drivers: [{ memberId: "m1", isPrimary: true }] }));
    expect(input).toMatchObject({ plate: "1234BCD", modelYear: 2023, fiscalHorsepower: 11.64, tankCapacityMl: 50_000, purchasePriceCents: 1_850_050, currentOdometerKm: 61_200, drivers: [{ memberId: "m1", isPrimary: true }] });
    expect(createVehicleSchema.safeParse(input).success).toBe(true);
    expect(vehicleDraftProblem(draft({ modelYear: "23" }))).toBe("modelYear");
    expect(vehicleDraftProblem(draft({ oilCapacity: "mucho" }))).toBe("oilCapacity");
  });

  it("RF-VEH-02 a y b: las secciones y el combustible siguen al tipo hasta que se tocan", () => {
    expect(vehicleCreateInput(draft({ type: "BICYCLE" }))).toEqual({ type: "BICYCLE", name: "León", fuelType: "NONE", ownershipKind: "OWNED" });
    expect(draftSections(draft({ type: "BICYCLE" }))).toEqual({ tracksOdometer: false, tracksEnergy: false, hasInspection: false, hasInsurance: false, hasTax: false });
    expect(vehicleCreateInput(draft({ type: "EBIKE", sections: { hasInsurance: true } }))).toMatchObject({ fuelType: "ELECTRIC", hasInsurance: true });
    expect(vehicleCreateInput(draft({ sections: { hasInspection: false } }))).toMatchObject({ hasInspection: false });
    expect(vehicleCreateInput(draft({ type: "BICYCLE", currentOdometer: "10" }))).not.toHaveProperty("currentOdometerKm");
  });

  it("RF-VEH-01 (edición): solo envía lo que cambia, y vacía con null", () => {
    const original = vehicleToDraft(saved, ",");
    expect(original).toMatchObject({ fiscalHorsepower: "11,64", tankCapacity: "50", purchasePrice: "18500,50", oilCapacity: "4,3" });
    expect(vehicleDraftProblem(original)).toBeNull();
    expect(vehicleUpdateInput(original, original)).toEqual({});
    const changes = vehicleUpdateInput({ ...original, make: "", powerKw: "85", quickFacts: { ...original.quickFacts, oilSpec: "5W30" } }, original);
    expect(changes).toEqual({ make: null, powerKw: 85, quickFacts: { tyreSizeFront: "205/55 R16", oilCapacityMl: 4_300, oilSpec: "5W30" } });
    expect(updateVehicleSchema.safeParse(changes).success).toBe(true);
  });

  it("RF-VEH-20 a y c: con el perfil ES propone la fecha de la ITV; no la pone sola", () => {
    const registered = draft({ firstRegistrationDate: "2023-05-10" });
    expect(vehicleDraftSuggestions(registered, "ES", TODAY).nextInspectionDate).toBe("2027-05-10");
    expect(vehicleCreateInput(registered)).not.toHaveProperty("nextInspectionDate");
    expect(vehicleDraftSuggestions(registered, "GENERIC", TODAY)).toEqual({ nextInspectionDate: null, environmentalLabel: null });
    expect(vehicleDraftSuggestions({ ...registered, isInspectionExempt: true }, "ES", TODAY).nextInspectionDate).toBeNull();
    expect(vehicleDraftSuggestions({ ...registered, nextInspectionDate: "2027-01-01" }, "ES", TODAY).nextInspectionDate).toBeNull();
  });

  it("RF-VEH-26 a y c, RF-VEH-01 d: propone el distintivo y avisa de matrícula y bastidor raros", () => {
    expect(vehicleDraftSuggestions(draft({ fuelType: "ELECTRIC" }), "ES", TODAY).environmentalLabel).toBe("0");
    expect(vehicleDraftWarnings({ plate: "AA-123-ZZ", vin: "VSSZZZ5FZORO12345" }, "ES")).toEqual(["PLATE_FORMAT_UNUSUAL", "VIN_SUSPICIOUS"]);
    expect(vehicleDraftWarnings({ plate: "AA-123-ZZ", vin: "ABC-1" }, "GENERIC")).toEqual([]);
    expect(vehicleDraftWarnings({ plate: "1234 bcd", vin: "" }, "ES")).toEqual([]);
  });

  it("RF-VEH-15 a y b (alta): se eligen las plantillas y se cambian sus intervalos; un eléctrico no ofrece aceite", () => {
    const keys = (patch: Partial<VehicleDraft>) => draftPlans(draft(patch)).map(({ template }) => template.key);
    expect(keys({})).toContain("engineOil");
    for (const key of ["engineOil", "sparkPlugs", "timingBelt"]) expect(keys({ fuelType: "ELECTRIC" })).not.toContain(key);
    const chosen = draft({ currentOdometer: "61200", plans: { engineOil: { title: "Aceite", intervalKm: "10.000" }, brakeFluid: { title: "Líquido de frenos" } } });
    expect(vehicleDraftProblem(chosen)).toBeNull();
    const input = vehicleCreateInput(chosen);
    expect(input.plans).toEqual([{ title: "Aceite", intervalKm: 10_000, intervalMonths: 12 }, { title: "Líquido de frenos", intervalKm: null, intervalMonths: 24 }]);
    expect(createVehicleSchema.safeParse(input).success).toBe(true);
    // Al cambiar a eléctrico deja de ofrecerse, y no viaja aunque estuviera elegido.
    expect(vehicleCreateInput({ ...chosen, fuelType: "ELECTRIC" }).plans?.map((plan) => plan.title)).toEqual(["Líquido de frenos"]);
    expect(vehicleCreateInput(draft())).not.toHaveProperty("plans");
  });

  it("RF-VEH-15 b y RF-VEH-13 (alta): un plan necesita algún intervalo y, si va por kilómetros, los actuales", () => {
    const oil = (choice: object, patch: Partial<VehicleDraft> = {}) => draft({ plans: { engineOil: { title: "Aceite", ...choice } }, ...patch });
    expect(vehicleDraftProblem(oil({}))).toBe("plansOdometer");
    expect(vehicleDraftProblem(oil({ intervalKm: "" }))).toBeNull();
    expect(vehicleDraftProblem(oil({ intervalKm: "", intervalMonths: "" }))).toBe("plans");
    expect(vehicleDraftProblem(oil({ intervalMonths: "0" }, { currentOdometer: "10" }))).toBe("plans");
    // Sin cuentakilómetros, solo por tiempo.
    expect(vehicleCreateInput(oil({}, { sections: { tracksOdometer: false } })).plans).toEqual([{ title: "Aceite", intervalKm: null, intervalMonths: 12 }]);
  });

  it("RF-VEH-25 (exención) y RF-VEH-40 (valor actual): se editan en la ficha", () => {
    const original = vehicleToDraft(saved, ",");
    expect(vehicleUpdateInput({ ...original, isTaxExempt: true, estimatedValue: "9000", estimatedValueDate: "2026-12-01", sections: { ...original.sections, hasTax: false } }, original)).toEqual({ isTaxExempt: true, estimatedValueCents: 900_000, estimatedValueDate: "2026-12-01", hasTax: false });
  });

  it("RF-VEH-32: siempre hay un conductor principal", () => {
    const two = toggleDriver(toggleDriver([], "m1", true), "m2", true);
    expect(two).toEqual([{ memberId: "m1", isPrimary: true }, { memberId: "m2", isPrimary: false }]);
    expect(setPrimaryDriver(two, "m2").find((driver) => driver.isPrimary)?.memberId).toBe("m2");
    expect(toggleDriver(two, "m1", false)).toEqual([{ memberId: "m2", isPrimary: true }]);
  });
});
