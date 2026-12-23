import { describe, expect, it } from "vitest";
import type { Diet, Supply } from "../domain/types";
import { currentDiet, dietCreateInput, dietProblem, dietUpdateInput, newDietDraft, openDiet } from "./use-diet-form";
import { formatAmount, packageDraft, parsePackage } from "./supply-amounts";
import { newSupplyDraft, orderedSupplyCategories, runOutWithPurchase, supplyCreateInput, supplyPreview, supplyProblem, supplyToDraft, supplyUpdateInput, type SupplyDraft } from "./use-supply-form";

const TODAY = "2026-12-22";
const audit = { createdByMemberId: null, createdAt: "", updatedAt: "", canUpdate: true, canDelete: true, documentCount: 0, expenseDocumentCount: 0 };
const supply = (overrides: Partial<Supply> = {}): Supply => ({
  id: "s1", petId: "p1", petName: "Nube", name: "Pienso A", brand: null, category: "FOOD", packageQuantity: 12_000, packageUnit: "GRAM", dailyConsumption: 400, restockMode: "ESTIMATED", restockIntervalDays: null,
  leadDays: 7, lastPurchasedOn: null, estimatedRunOutDate: null, restockOn: null, usualPriceCents: 4_550, shopContactId: null, shopContact: null, isActive: true, pendingProposalId: null, canRequestRestock: false, ...audit, ...overrides,
});
const draft = (overrides: Partial<SupplyDraft> = {}): SupplyDraft => ({ ...newSupplyDraft("p1"), name: "Pienso A", packageText: "12", daily: "400", ...overrides });
const diet = (overrides: Partial<Diet> = {}): Diet => ({ id: "d1", petId: "p1", foodName: "Pienso A", brand: null, foodType: "DRY", dailyAmountGrams: 400, mealsPerDay: 2, mealTimes: ["08:00"], supplyId: null, supplyName: null, startDate: "2026-11-01", endDate: null, notes: null, ...audit, ...overrides });

describe("cantidades de un suministro", () => {
  it("RF-MAS-91 (unidades): un saco se escribe en kilos y se guarda en gramos", () => {
    expect(parsePackage("12", "KILOGRAM")).toBe(12_000);
    expect(parsePackage("1,5", "KILOGRAM")).toBe(1_500);
    expect(parsePackage("1.25", "LITER")).toBe(1_250);
    expect(parsePackage("350", "GRAM")).toBe(350);
    for (const [text, unit] of [["0", "KILOGRAM"], ["1,2345", "KILOGRAM"], ["1,5", "GRAM"], ["", "UNIT"], ["-3", "UNIT"]] as const) expect(parsePackage(text, unit)).toBeNull();
    expect(packageDraft(12_500, "GRAM", ",")).toEqual({ packageText: "12,5", packageUnit: "KILOGRAM" });
    expect(packageDraft(350, "GRAM", ",")).toEqual({ packageText: "350", packageUnit: "GRAM" });
    expect(packageDraft(30, "UNIT", ",")).toEqual({ packageText: "30", packageUnit: "UNIT" });
    expect([formatAmount(12_000, "GRAM", "es"), formatAmount(1_500, "MILLILITER", "es"), formatAmount(400, "GRAM", "es"), formatAmount(3, "UNIT", "es")]).toEqual(["12 kg", "1,5 l", "400 g", null]);
  });
});

describe("formulario de un suministro", () => {
  it("RF-MAS-91 (a): el alimento va primero y la arena no se propone a un perro, pero está", () => {
    expect(orderedSupplyCategories(["dog"])[0]).toBe("FOOD");
    expect(orderedSupplyCategories(["dog", "dog"]).at(-1)).toBe("LITTER");
    expect(orderedSupplyCategories(["dog", "cat"]).indexOf("LITTER")).toBe(1);
  });

  it("RF-MAS-91 (b): cada modo pide y envía solo lo suyo", () => {
    expect(supplyProblem(draft({ packageText: "" }))).toBe("package");
    expect(supplyProblem(draft({ daily: "0" }))).toBe("daily");
    expect(supplyProblem(draft({ restockMode: "FIXED_INTERVAL" }))).toBe("intervalDays");
    expect(supplyProblem(draft({ restockMode: "MANUAL", packageText: "", daily: "", leadDays: "" }))).toBeNull();
    expect(supplyCreateInput(draft())).toEqual({ petId: "p1", name: "Pienso A", category: "FOOD", restockMode: "ESTIMATED", packageQuantity: 12_000, packageUnit: "GRAM", dailyConsumption: 400, leadDays: 7 });
    expect(supplyCreateInput(draft({ restockMode: "FIXED_INTERVAL", intervalDays: "30" }))).toEqual({ petId: "p1", name: "Pienso A", category: "FOOD", restockMode: "FIXED_INTERVAL", packageUnit: "GRAM", restockIntervalDays: 30, leadDays: 7 });
    expect(supplyCreateInput(draft({ restockMode: "MANUAL", petId: null }))).toEqual({ name: "Pienso A", category: "FOOD", restockMode: "MANUAL", packageUnit: "GRAM" });
  });

  it("RF-MAS-91 (edición): solo viaja lo que cambia, y pasar a otro modo no borra lo del anterior", () => {
    const saved = supply();
    expect(supplyUpdateInput(supplyToDraft(saved, ","), saved)).toEqual({});
    expect(supplyUpdateInput({ ...supplyToDraft(saved, ","), restockMode: "MANUAL" }, saved)).toEqual({ restockMode: "MANUAL" });
    expect(supplyUpdateInput({ ...supplyToDraft(saved, ","), packageText: "15", price: "" }, saved)).toEqual({ packageQuantity: 15_000, usualPriceCents: null });
    const newer = supply({ category: "FUTURE", usualPriceCents: null });
    expect(supplyUpdateInput(supplyToDraft(newer, ","), newer)).toEqual({});
  });

  it("RF-MAS-92 (previsión): lo que dura un envase y cuándo se acabará con una compra más", () => {
    expect(supplyPreview(draft(), TODAY)).toEqual({ days: 30, runOutOn: "2027-01-21" });
    expect(supplyPreview(draft({ daily: "" }), TODAY)).toBeNull();
    expect(supplyPreview(draft({ restockMode: "MANUAL" }), TODAY)).toBeNull();
    const left = supply({ lastPurchasedOn: "2026-12-01", estimatedRunOutDate: "2026-12-31" });
    expect(runOutWithPurchase(left, TODAY, 1)).toBe("2027-01-30");
    expect(runOutWithPurchase(left, TODAY, 2)).toBe("2027-03-01");
    // Anterior a la última: cambia la cuenta entera, y la hace el servidor.
    expect(runOutWithPurchase(left, "2026-11-20", 1)).toBeNull();
  });
});

describe("formulario de una dieta", () => {
  it("RF-MAS-90 (a): lo opcional no viaja vacío y las horas van ordenadas", () => {
    const base = { ...newDietDraft(TODAY), foodName: " Pienso B " };
    expect(dietCreateInput(base, "p1")).toEqual({ petId: "p1", foodName: "Pienso B", foodType: "DRY", startDate: TODAY });
    expect(dietCreateInput({ ...base, amount: "400", meals: "2", times: ["20:00", "", "08:00"] }, "p1")).toMatchObject({ dailyAmountGrams: 400, mealsPerDay: 2, mealTimes: ["08:00", "20:00"] });
    expect(dietProblem({ ...base, times: ["08:00", "08:00"] }, null)).toBe("timesRepeated");
    expect(dietUpdateInput({ ...base, foodName: "Pienso A", amount: "300", meals: "2", times: [""], startDate: "2026-11-01" }, diet())).toEqual({ dailyAmountGrams: 300, mealTimes: [] });
  });

  it("RF-MAS-90 (b, c): la nueva empieza después que la abierta; con un cambio previsto, la de hoy es otra", () => {
    const base = { ...newDietDraft(TODAY), foodName: "Pienso B" };
    expect(dietProblem(base, diet())).toBeNull();
    expect(dietProblem({ ...base, startDate: "2026-11-01" }, diet())).toBe("notAfterCurrent");
    const planned = diet({ id: "d2", startDate: "2027-01-01" });
    const today = diet({ endDate: "2026-12-31" });
    expect([currentDiet([planned, today], TODAY)?.id, openDiet([planned, today])?.id]).toEqual(["d1", "d2"]);
  });
});
