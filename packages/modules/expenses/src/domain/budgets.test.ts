import { describe, expect, it } from "vitest";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { addMonths, anyOverlap, budgetProgress, canSetFrom, isMonth, monthDates, monthOf, monthStart, planBudgetRemove, planBudgetSet, ruleCovers, ruleFor, rulesOverlap, type BudgetRule } from "./budgets";

const day = (value: string) => value as PlainDate;
const rule = (id: string, amountCents: number, from: string, to: string | null = null): BudgetRule => ({ id, amountCents, validFrom: day(`${from}-01`), validTo: to === null ? null : day(`${to}-01`) });

describe("presupuestos: selector de mes", () => {
  it("RF-GAS-49 (selector de mes): un mes es «AAAA-MM» con un mes real", () => {
    for (const good of ["2026-12", "2027-01", "1999-09"]) expect(isMonth(good), good).toBe(true);
    for (const bad of ["2026-13", "2026-00", "2026-1", "26-12", "2026-12-01", "", "2026/12", "0000-01", "1899-12", "9999-12"]) expect(isMonth(bad), bad).toBe(false);
    expect(() => monthStart("2026-13")).toThrow(RangeError);
  });

  it("RF-GAS-49 (selector de mes): mes anterior y siguiente cruzan el año en los dos sentidos", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
    expect(addMonths("2026-12", -12)).toBe("2025-12");
    expect(addMonths("2026-03", 0)).toBe("2026-03");
  });

  it("RF-GAS-48 CA1: el mes de una fecha y sus días, con febrero bisiesto y sin él", () => {
    expect(monthOf(day("2026-12-31"))).toBe("2026-12");
    expect(monthOf(day("2027-01-01"))).toBe("2027-01");
    expect(monthDates("2026-12")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(monthDates("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(monthDates("2027-02")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(() => monthOf(day("2026-02-30"))).toThrow(RangeError);
  });

  it("RF-GAS-49 CA2: un presupuesto se fija desde el mes en curso o uno posterior, nunca desde uno pasado", () => {
    expect(canSetFrom("2026-12", "2026-12")).toBe(true);
    expect(canSetFrom("2027-01", "2026-12")).toBe(true);
    expect(canSetFrom("2026-11", "2026-12")).toBe(false);
    expect(canSetFrom("2026-13", "2026-12")).toBe(false);
  });
});

describe("presupuestos: semáforo", () => {
  it.each([
    // [gastado, límite, porcentaje, barra, estado]
    [0, 10_000, 0, 0, "OK"],
    [7_999, 10_000, 79, 79, "OK"],
    [8_000, 10_000, 80, 80, "WARNING"],
    [9_999, 10_000, 99, 99, "WARNING"],
    [10_000, 10_000, 100, 100, "WARNING"],
    [10_001, 10_000, 100, 100, "OVER"],
    [10_100, 10_000, 101, 100, "OVER"],
    [35_000, 10_000, 350, 100, "OVER"],
    // Límites que no son múltiplos de 100: el umbral se decide en céntimos, no con el porcentaje truncado.
    [2, 3, 66, 66, "OK"],
    [3, 3, 100, 100, "WARNING"],
    [4, 3, 133, 100, "OVER"],
    [799, 999, 79, 79, "OK"],
    [800, 999, 80, 80, "WARNING"],
    [1, 1, 100, 100, "WARNING"],
  ])("RF-GAS-48: gastado %i de %i → %i %%, barra al %i %%, %s", (spent, limit, percentage, barPercent, status) => {
    expect(budgetProgress(spent, limit)).toEqual({ percentage, barPercent, status });
  });

  it("RF-GAS-48 CA2, CA3: solo céntimos enteros; un límite de cero o negativo no es un presupuesto", () => {
    expect(() => budgetProgress(100, 0)).toThrow(RangeError);
    expect(() => budgetProgress(100, -5)).toThrow(RangeError);
    expect(() => budgetProgress(10.5, 100)).toThrow(RangeError);
    expect(() => budgetProgress(-1, 100)).toThrow(RangeError);
  });
});

describe("presupuestos: reglas vigentes por meses", () => {
  it("RF-GAS-49 CA1: una regla indefinida fijada en diciembre vale en enero y en cualquier mes posterior, y no antes", () => {
    const december = rule("a", 30_000, "2026-12");
    expect(ruleCovers(december, "2026-11")).toBe(false);
    expect(ruleCovers(december, "2026-12")).toBe(true);
    expect(ruleCovers(december, "2027-01")).toBe(true);
    expect(ruleCovers(december, "2031-06")).toBe(true);
  });

  it("RF-GAS-49: el intervalo es semiabierto: el mes de cierre ya no está cubierto", () => {
    const closed = rule("a", 30_000, "2026-10", "2026-12");
    expect(ruleCovers(closed, "2026-10")).toBe(true);
    expect(ruleCovers(closed, "2026-11")).toBe(true);
    expect(ruleCovers(closed, "2026-12")).toBe(false);
    expect(ruleFor([closed, rule("b", 100, "2026-12")], "2026-12")?.id).toBe("b");
    expect(ruleFor([closed], "2027-01")).toBeNull();
  });

  it("RF-GAS-46 CA2: dos reglas solapan si comparten algún mes; las contiguas no", () => {
    expect(rulesOverlap(rule("a", 1, "2026-01", "2026-03"), rule("b", 1, "2026-03"))).toBe(false);
    expect(rulesOverlap(rule("a", 1, "2026-01", "2026-04"), rule("b", 1, "2026-03"))).toBe(true);
    expect(rulesOverlap(rule("a", 1, "2026-01"), rule("b", 1, "2030-01"))).toBe(true);
    expect(rulesOverlap(rule("a", 1, "2026-01", "2026-02"), rule("b", 1, "2025-01", "2026-01"))).toBe(false);
    expect(rulesOverlap(rule("a", 1, "2026-05", "2026-06"), rule("b", 1, "2026-01", "2026-12"))).toBe(true);
    expect(anyOverlap([rule("a", 1, "2026-01", "2026-03"), rule("c", 1, "2026-06", "2026-07")], [rule("b", 1, "2026-03", "2026-06")])).toBe(false);
    expect(anyOverlap([rule("a", 1, "2026-01", "2026-03"), rule("c", 1, "2026-06")], [rule("b", 1, "2026-03", "2026-07")])).toBe(true);
    expect(anyOverlap([], [rule("b", 1, "2026-03")])).toBe(false);
  });
});

describe("presupuestos: fijar y quitar", () => {
  it("RF-GAS-48: el primer presupuesto de una categoría es una regla indefinida desde ese mes", () => {
    expect(planBudgetSet([], "2026-12", 30_000)).toEqual({ insert: { amountCents: 30_000, validFrom: "2026-12-01", validTo: null } });
  });

  it("RF-GAS-49 CA2: cambiar el importe en marzo cierra la regla en marzo y abre otra; febrero conserva el importe anterior", () => {
    const plan = planBudgetSet([rule("a", 30_000, "2026-01")], "2026-03", 45_000);
    expect(plan).toEqual({ close: { id: "a", validTo: "2026-03-01" }, insert: { amountCents: 45_000, validFrom: "2026-03-01", validTo: null } });
  });

  it("RF-GAS-49: cambiar el importe en el mismo mes en que empezó la regla solo cambia su importe (no hay histórico que conservar)", () => {
    expect(planBudgetSet([rule("a", 30_000, "2026-03")], "2026-03", 45_000)).toEqual({ update: { id: "a", amountCents: 45_000 } });
    expect(planBudgetSet([rule("a", 30_000, "2026-03")], "2026-03", 30_000)).toBeNull();
    expect(planBudgetSet([rule("a", 30_000, "2026-01")], "2026-03", 30_000)).toBeNull();
  });

  it("RF-GAS-49: lo ya fijado para más adelante no se pisa: la regla nueva llega hasta donde llegaba la que sustituye o hasta la siguiente", () => {
    // Enero–abril a 300 y de abril en adelante a 500; en febrero se cambia a 400.
    const rules = [rule("a", 30_000, "2026-01", "2026-04"), rule("b", 50_000, "2026-04")];
    expect(planBudgetSet(rules, "2026-02", 40_000)).toEqual({ close: { id: "a", validTo: "2026-02-01" }, insert: { amountCents: 40_000, validFrom: "2026-02-01", validTo: "2026-04-01" } });
    // Tras quitar el presupuesto queda un hueco: una regla nueva en el hueco llega hasta la siguiente.
    const gap = [rule("a", 30_000, "2025-01", "2025-06"), rule("b", 50_000, "2026-04")];
    expect(planBudgetSet(gap, "2026-01", 40_000)).toEqual({ insert: { amountCents: 40_000, validFrom: "2026-01-01", validTo: "2026-04-01" } });
    expect(planBudgetSet(gap, "2026-06", 40_000)).toEqual({ close: { id: "b", validTo: "2026-06-01" }, insert: { amountCents: 40_000, validFrom: "2026-06-01", validTo: null } });
  });

  it("RF-GAS-49 CA4: borrar cierra la regla a partir del mes en curso; los meses anteriores conservan su histórico", () => {
    expect(planBudgetRemove([rule("a", 30_000, "2026-01")], "2026-03")).toEqual({ close: { id: "a", validTo: "2026-03-01" }, remove: [] });
    // Fijada este mismo mes: no tiene histórico, se borra la fila.
    expect(planBudgetRemove([rule("a", 30_000, "2026-03")], "2026-03")).toEqual({ remove: ["a"] });
    // Con cambios ya programados para más adelante: también se van.
    expect(planBudgetRemove([rule("a", 30_000, "2026-01", "2026-05"), rule("b", 50_000, "2026-05")], "2026-03")).toEqual({ close: { id: "a", validTo: "2026-03-01" }, remove: ["b"] });
    // Las reglas ya cerradas no se tocan y no hay nada que quitar.
    expect(planBudgetRemove([rule("a", 30_000, "2026-01", "2026-03")], "2026-03")).toBeNull();
    expect(planBudgetRemove([rule("a", 30_000, "2026-01", "2026-02")], "2026-03")).toBeNull();
    expect(planBudgetRemove([], "2026-03")).toBeNull();
  });

  it("RF-GAS-49 CA1 a CA4: fijar en diciembre, cambiar en marzo y borrar en junio deja cada mes con lo que tenía", () => {
    let rules: BudgetRule[] = [];
    let seq = 0;
    const apply = (month: string, amountCents: number) => {
      const plan = planBudgetSet(rules, month, amountCents);
      if (!plan) return;
      if (plan.update) rules = rules.map((item) => (item.id === plan.update?.id ? { ...item, amountCents: plan.update.amountCents } : item));
      if (plan.close) rules = rules.map((item) => (item.id === plan.close?.id ? { ...item, validTo: plan.close.validTo } : item));
      if (plan.insert) rules = [...rules, { id: `r${(seq += 1)}`, ...plan.insert }];
    };
    apply("2026-12", 30_000);
    apply("2027-03", 45_000);
    const removal = planBudgetRemove(rules, "2027-06");
    rules = rules.filter((item) => !removal?.remove.includes(item.id)).map((item) => (item.id === removal?.close?.id ? { ...item, validTo: removal.close.validTo } : item));

    const amountIn = (month: string) => ruleFor(rules, month)?.amountCents ?? null;
    expect(amountIn("2026-11")).toBeNull();
    expect(amountIn("2026-12")).toBe(30_000);
    expect(amountIn("2027-01")).toBe(30_000);
    expect(amountIn("2027-02")).toBe(30_000);
    expect(amountIn("2027-03")).toBe(45_000);
    expect(amountIn("2027-05")).toBe(45_000);
    expect(amountIn("2027-06")).toBeNull();
    expect(amountIn("2028-01")).toBeNull();
    expect(anyOverlap([rules[0] as BudgetRule], [rules[1] as BudgetRule])).toBe(false);
  });
});
