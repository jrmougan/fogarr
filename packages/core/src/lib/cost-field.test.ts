import { describe, expect, it } from "vitest";
import { canAllocateTo, checkCostField, expenseOffer, initialCostValues, isLinkableCost, parseCostAmount, type CostHousehold } from "./cost-field";

const TODAY = "2026-12-20";
const household = (overrides: Partial<CostHousehold> = {}): CostHousehold => ({
  status: "ACTIVE",
  modules: [{ id: "expenses", enabled: true }],
  permissions: ["expenses.expense.create"],
  ...overrides,
});
const cost = (status: string) => ({ amountCents: 4205, date: "2026-11-02", paidByMemberId: "m2", status });
const typed = { amountText: "12,50", date: TODAY, paidByMemberId: "m1", addToExpenses: true };

describe("reglas del campo de coste", () => {
  it("RF-NUC-125: «Añadir a Gastos» solo se ofrece con Gastos activo, permiso para crear gastos y hogar activo", () => {
    expect(expenseOffer(household())).toBe("offered");
    expect(expenseOffer(household({ modules: [{ id: "expenses", enabled: false }] }))).toBe("none");
    expect(expenseOffer(household({ modules: [] }))).toBe("none");
    expect(expenseOffer(household({ permissions: [] }))).toBe("none");
    expect(expenseOffer(household({ status: "ARCHIVED" }))).toBe("none");
    expect(expenseOffer(household({ status: "SETTLING" }))).toBe("settling");
    expect(expenseOffer(household({ status: "SETTLING", permissions: [] }))).toBe("none");
    expect(expenseOffer(undefined)).toBe("none");
  });

  it("RF-NUC-174: «Imputar a» solo se ofrece con el hogar y el módulo activos, y con permiso para ver y registrar sus costes", () => {
    const pets = { id: "pets", costs: { readPermission: "pets.cost.read" }, entities: [{}, { costAllocationPermission: "pets.log.create" }] };
    const home = (over: Partial<CostHousehold> = {}) => household({ modules: [{ id: "pets", enabled: true }], permissions: ["pets.cost.read", "pets.log.create"], ...over });
    expect(canAllocateTo(home(), pets)).toBe(true);
    expect(canAllocateTo(undefined, pets)).toBe(false);
    for (const over of [{ status: "SETTLING" }, { status: "ARCHIVED" }, { modules: [{ id: "pets", enabled: false }] }, { permissions: ["pets.cost.read"] }, { permissions: ["pets.log.create"] }]) expect(canAllocateTo(home(over), pets), JSON.stringify(over)).toBe(false);
    expect(canAllocateTo(home(), { ...pets, entities: [{}] })).toBe(false);
    expect(canAllocateTo(home(), { id: "pets", entities: pets.entities })).toBe(false);
  });

  it("RF-NUC-125: un coste nuevo parte de hoy, del miembro actual y de la casilla marcada", () => {
    const values = initialCostValues({ today: TODAY, selfMemberId: "m1" });
    expect(values).toEqual({ amountText: "", date: TODAY, paidByMemberId: "m1", addToExpenses: true });
    expect(checkCostField(values, { today: TODAY, offersExpense: true })).toEqual({ output: null, problems: { amount: "INVALID_AMOUNT" } });
    expect(checkCostField(typed, { today: TODAY, offersExpense: true }).output).toEqual({ amountCents: 1250, date: TODAY, paidByMemberId: "m1", createExpense: true });
    expect(checkCostField({ ...typed, addToExpenses: false }, { today: TODAY, offersExpense: true }).output?.createExpense).toBe(false);
  });

  it("RF-NUC-129: si no se ofrece, se envía `false` y no sale un aviso que nadie puede evitar", () => {
    expect(checkCostField(typed, { today: TODAY, offersExpense: false }).output?.createExpense).toBe(false);
  });

  it("RF-NUC-125: un coste ya guardado conserva sus valores; sin gasto la casilla empieza desmarcada y con gasto no hay nada que decidir", () => {
    for (const status of ["UNLINKED", "DETACHED"]) {
      const values = initialCostValues({ cost: cost(status), today: TODAY, selfMemberId: "m1" });
      expect(values).toEqual({ amountText: "42,05", date: "2026-11-02", paidByMemberId: "m2", addToExpenses: false });
      expect(checkCostField(values, { today: TODAY, offersExpense: true, cost: cost(status) }).output?.createExpense).toBe(false);
      expect(checkCostField({ ...values, addToExpenses: true }, { today: TODAY, offersExpense: true, cost: cost(status) }).output?.createExpense).toBe(true);
    }
    const linked = initialCostValues({ cost: cost("LINKED"), today: TODAY, selfMemberId: "m1", decimalSeparator: "." });
    expect(linked.amountText).toBe("42.05");
    expect(checkCostField(linked, { today: TODAY, offersExpense: false, cost: cost("LINKED") }).output).toEqual({ amountCents: 4205, date: "2026-11-02", paidByMemberId: "m2", createExpense: undefined });
  });

  it("RF-NUC-125: admite 0 y rechaza importes y fechas que no valen", () => {
    expect(parseCostAmount("0")).toBe(0);
    for (const bad of ["", "-1", "1,234", "abc", "1000000"]) expect(parseCostAmount(bad), bad).toBeNull();
    expect(checkCostField({ ...typed, amountText: "0" }, { today: TODAY, offersExpense: true }).output?.amountCents).toBe(0);
    expect(checkCostField({ ...typed, date: "2026-02-30" }, { today: TODAY, offersExpense: true }).problems).toEqual({ date: "INVALID_DATE" });
    expect(checkCostField({ ...typed, paidByMemberId: "" }, { today: TODAY, offersExpense: true }).problems).toEqual({ payer: "INVALID_PAYER" });
  });

  it("RF-NUC-125: lo que Gastos no admitiría (fecha futura, pagador que salió) solo se corta si el coste va a Gastos", () => {
    const future = { ...typed, date: "2026-12-22" };
    expect(checkCostField({ ...typed, date: "2026-12-21" }, { today: TODAY, offersExpense: true }).problems).toEqual({});
    expect(checkCostField(future, { today: TODAY, offersExpense: true }).problems).toEqual({ date: "FUTURE_DATE" });
    // Un coste sin gasto que ya tenía esa fecha: al pedir el gasto también se corta.
    const unlinked = { status: "UNLINKED", amountCents: 1000, date: "2026-12-22", paidByMemberId: null } as const;
    expect(checkCostField(future, { today: TODAY, offersExpense: true, cost: unlinked }).problems).toEqual({ date: "FUTURE_DATE" });
    expect(checkCostField({ ...future, addToExpenses: false }, { today: TODAY, offersExpense: true, cost: unlinked }).problems).toEqual({});
    expect(checkCostField(future, { today: TODAY, offersExpense: false }).problems).toEqual({});
    expect(checkCostField(typed, { today: TODAY, offersExpense: true, formerMemberIds: ["m1"] }).problems).toEqual({ payer: "FORMER_PAYER" });
    expect(checkCostField(typed, { today: TODAY, offersExpense: false, formerMemberIds: ["m1"] }).problems).toEqual({});
  });

  it("RF-NUC-127: solo se pasa a Gastos un coste sin gasto y con importe", () => {
    expect(isLinkableCost({ status: "UNLINKED", amountCents: 1 })).toBe(true);
    expect(isLinkableCost({ status: "DETACHED", amountCents: 1 })).toBe(true);
    expect(isLinkableCost({ status: "LINKED", amountCents: 1 })).toBe(false);
    expect(isLinkableCost({ status: "UNLINKED", amountCents: 0 })).toBe(false);
  });
});
