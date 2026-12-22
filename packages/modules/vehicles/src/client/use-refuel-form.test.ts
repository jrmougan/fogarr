import { describe, expect, it } from "vitest";
import { VEHICLES_DEFAULT_SETTINGS } from "../domain/settings";
import type { Refuel } from "../domain/types";
import { formatConsumption, formatKm, parseKm, parseThousandths } from "./number-text";
import { newRefuelDraft, preselectedVehicle, readRefuelDraft, refuelCreateInput, refuelExpenseByDefault, refuelToDraft, refuelUpdateInput, refuelVehicles, type RefuelDraft } from "./use-refuel-form";

const car = { fuelType: "GASOLINE", tracksOdometer: true, homeElectricityPriceMillis: null };
const plugin = { fuelType: "PLUGIN_HYBRID_GASOLINE", tracksOdometer: true, homeElectricityPriceMillis: 150 };
const draft = (patch: Partial<RefuelDraft> = {}): RefuelDraft => ({ ...newRefuelDraft("2026-12-22"), ...patch });
const saved: Refuel = {
  id: "r1", vehicleId: "v1", refuelDate: "2026-11-20", energyKind: "GASOLINE", quantityMilli: 40_000, amountCents: 5_836, unitPriceMillis: 1_459, odometerKm: 61_200, isFullTank: true, missedPrevious: false,
  chargeKind: null, station: "Repsol", notes: null, receiptAttachmentIds: [], segment: null, createdByMemberId: "m1", createdAt: "", updatedAt: "", canUpdate: true, canDelete: true,
};

describe("formulario de repostaje", () => {
  it("RF-VEH-08 a: con dos de los tres valores calcula el tercero, sea cual sea", () => {
    const read = (patch: Partial<RefuelDraft>) => {
      const { amounts, calculated, problem } = readRefuelDraft(draft(patch), car);
      return [calculated, amounts.quantityMilli, amounts.unitPriceMillis, amounts.amountCents, problem];
    };
    expect(read({ quantity: "40", amount: "58,36" })).toEqual(["unitPrice", 40_000, 1_459, 5_836, null]);
    expect(read({ quantity: "40", unitPrice: "1.459" })).toEqual(["amount", 40_000, 1_459, 5_836, null]);
    expect(read({ unitPrice: "1,459", amount: "58,36" })).toEqual(["quantity", 40_000, 1_459, 5_836, null]);
    expect(read({ quantity: "40" })).toEqual([null, 40_000, null, null, null]);
  });

  it("RF-VEH-08 a: avisa antes de enviar si los tres no cuadran, con el margen del servidor", () => {
    const problem = (amount: string) => readRefuelDraft(draft({ quantity: "40", unitPrice: "1,459", amount }), car).problem;
    expect(problem("58,38")).toBeNull();
    expect(problem("58,80")).toBeNull();
    expect(problem("55")).toBe("mismatch");
  });

  it("RF-VEH-08: dice qué campo no vale; sin cantidad no se guarda", () => {
    expect(readRefuelDraft(draft(), car).problem).toBe("missing");
    expect(readRefuelDraft(draft({ quantity: "0" }), car).problem).toBe("quantity");
    expect(readRefuelDraft(draft({ quantity: "40", unitPrice: "x" }), car)).toMatchObject({ problem: "unitPrice", calculated: null });
    expect(readRefuelDraft(draft({ quantity: "40", odometer: "61,5" }), car).problem).toBe("odometer");
    expect(readRefuelDraft(draft({ quantity: "40", refuelDate: "" }), car).problem).toBe("date");
  });

  it("RF-VEH-08 b: propone la energía del vehículo y solo ofrece las que usa", () => {
    expect(readRefuelDraft(draft(), plugin)).toMatchObject({ energyKind: "GASOLINE", energies: ["GASOLINE", "ELECTRICITY"], unit: "L", chargeKind: null });
    expect(readRefuelDraft(draft(), { ...car, fuelType: "ELECTRIC" })).toMatchObject({ energyKind: "ELECTRICITY", unit: "kWh" });
  });

  it("RF-VEH-12 y RF-VEH-39: la recarga en casa propone la tarifa y no va a Gastos", () => {
    const home = readRefuelDraft(draft({ energyKind: "ELECTRICITY", quantity: "20" }), plugin);
    expect(home).toMatchObject({ chargeKind: "HOME", fromHomePrice: true, amounts: { amountCents: 300 }, isHomeCharge: true });
    expect(refuelExpenseByDefault(VEHICLES_DEFAULT_SETTINGS, true)).toBe(false);
    expect(refuelExpenseByDefault(VEHICLES_DEFAULT_SETTINGS, false)).toBe(true);
    // Un importe tecleado, aunque sea 0, manda sobre la tarifa; fuera de casa no se propone.
    expect(readRefuelDraft(draft({ energyKind: "ELECTRICITY", quantity: "20", amount: "0" }), plugin)).toMatchObject({ fromHomePrice: false, amounts: { amountCents: 0 } });
    expect(readRefuelDraft(draft({ energyKind: "ELECTRICITY", quantity: "20", chargeKind: "PUBLIC_DC" }), plugin).amounts.amountCents).toBeNull();
  });

  it("RF-VEH-08 (alta): envía lo tecleado y lo calculado, sin campos vacíos", () => {
    expect(refuelCreateInput(draft({ quantity: "38,4", amount: "56,03", odometer: "61.200", station: " Repsol " }), car)).toEqual({ refuelDate: "2026-12-22", energyKind: "GASOLINE", quantityMilli: 38_400, unitPriceMillis: 1_459, amountCents: 5_603, odometerKm: 61_200, isFullTank: true, missedPrevious: false, station: "Repsol" });
  });

  it("RF-VEH-08 (edición): solo envía lo que cambia; al corregir el importe, el precio lo sigue", () => {
    const original = refuelToDraft(saved, ",");
    expect(original).toMatchObject({ quantity: "40", unitPrice: "", amount: "58,36", odometer: "61200" });
    expect(refuelUpdateInput(original, saved, car, ",")).toEqual({});
    expect(refuelUpdateInput({ ...original, amount: "60" }, saved, car, ",")).toEqual({ quantityMilli: 40_000, unitPriceMillis: 1_500, amountCents: 6_000 });
    expect(refuelUpdateInput({ ...original, station: "", odometer: "" }, saved, car, ",")).toEqual({ station: null, odometerKm: null });
    expect(refuelUpdateInput({ ...original, amount: "" }, saved, car, ",")).toEqual({ quantityMilli: 40_000, unitPriceMillis: null, amountCents: null });
    expect(refuelUpdateInput({ ...original, notes: "x" }, saved, { ...car, tracksOdometer: false }, ",")).toEqual({ notes: "x" });
  });

  it("RF-VEH-12 (edición): cambiar solo las notas de una recarga en casa sin importe no le pone la tarifa", () => {
    const home: Refuel = { ...saved, energyKind: "ELECTRICITY", chargeKind: "HOME", quantityMilli: 40_000, unitPriceMillis: null, amountCents: null };
    const original = refuelToDraft(home, ",");
    expect(refuelUpdateInput({ ...original, notes: "x" }, home, plugin, ",")).toEqual({ notes: "x" });
    expect(refuelUpdateInput({ ...original, quantity: "20" }, home, plugin, ",")).toEqual({ quantityMilli: 20_000, unitPriceMillis: 150, amountCents: 300 });
  });

  it("RF-VEH-08 (edición): un precio que no sale de los otros dos se conserva a la vista", () => {
    const rounded = { ...saved, unitPriceMillis: 1_460 };
    const original = refuelToDraft(rounded, ",");
    expect(original.unitPrice).toBe("1,46");
    expect(refuelUpdateInput(original, rounded, car, ",")).toEqual({});
  });

  it("RF-VEH-08 d y RF-VEH-33: ofrece primero los propios y abre el último usado", () => {
    const vehicle = (id: string, extra = {}) => ({ id, name: id, tracksEnergy: true, isMine: false, archivedAt: null as string | null, ...extra });
    const list = refuelVehicles([vehicle("a"), vehicle("b", { isMine: true }), vehicle("bici", { tracksEnergy: false }), vehicle("viejo", { archivedAt: "2026-01-01" })]);
    expect(list.map(({ id }) => id)).toEqual(["b", "a"]);
    expect(preselectedVehicle(list, undefined, "a")?.id).toBe("a");
    expect(preselectedVehicle(list, "bici")?.id).toBe("b");
  });

  it("RF-VEH-10: enseña el consumo en la unidad del hogar", () => {
    expect(formatConsumption(6_400, "GASOLINE", "PER_100_KM", "es")).toBe("6,4 L/100 km");
    expect(formatConsumption(6_400, "GASOLINE", "KM_PER_UNIT", "es")).toBe("15,63 km/L");
    expect(formatConsumption(15_250, "ELECTRICITY", "PER_100_KM", "es")).toBe("15,25 kWh/100 km");
  });

  it("RF-VEH-07: los kilómetros admiten separador de millares, no decimales", () => {
    expect([parseKm("61.200"), parseKm("61 200"), parseKm("1.061.200"), parseKm("61,2"), parseKm("-1"), parseKm("99999999")]).toEqual([61_200, 61_200, 1_061_200, null, null, null]);
    expect(formatKm(6_120, "es")).toBe("6.120 km");
    expect([parseThousandths("38,4"), parseThousandths("38.4001")]).toEqual([38_400, null]);
  });
});
