import { describe, expect, it } from "vitest";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { computeNextDueDate, isOverdue, previewDueDates, suggestFirstDueDate, taskBucket } from "./schedule";
import type { TaskRecurrence } from "./types";

const at = (date: string) => ({ anchorDate: date, seriesDate: date, dueDate: date });
const done = (on: string) => ({ kind: "complete", on }) as const;
const skipped = (on: string) => ({ kind: "skip", on }) as const;

describe("computeNextDueDate", () => {
  it("RF-MAN-19 (a): con anclaje COMPLETION, una trimestral hecha con 10 días de retraso se repite 3 meses después de hacerla", () => {
    expect(computeNextDueDate({ unit: "MONTH", every: 3, anchor: "COMPLETION" }, at("2026-01-10"), done("2026-01-20"))).toBe("2026-04-20");
  });

  it("RF-MAN-19 (b): con anclaje DUE, una anual hecha con 14 meses de retraso pasa al ciclo siguiente, sin dos ocurrencias seguidas", () => {
    expect(computeNextDueDate({ unit: "YEAR", every: 1, anchor: "DUE" }, at("2025-10-01"), done("2026-12-01"))).toBe("2027-10-01");
  });

  it("RF-MAN-19 (b): con anclaje DUE, una anual hecha tres semanas antes no vuelve a salir en su fecha", () => {
    expect(computeNextDueDate({ unit: "YEAR", every: 1, anchor: "DUE" }, at("2026-10-01"), done("2026-09-10"))).toBe("2027-10-01");
  });

  it("RF-MAN-19 (c): una mensual del día 31 cae en el último día de febrero y vuelve al 31 en marzo", () => {
    const monthly: TaskRecurrence = { unit: "MONTH", every: 1, anchor: "DUE" };
    expect(computeNextDueDate(monthly, at("2027-01-31"), done("2027-01-31"))).toBe("2027-02-28");
    expect(computeNextDueDate(monthly, { anchorDate: "2027-01-31", seriesDate: "2027-02-28", dueDate: "2027-02-28" }, done("2027-02-28"))).toBe("2027-03-31");
    expect(computeNextDueDate({ unit: "YEAR", every: 1, anchor: "DUE" }, at("2028-02-29"), done("2028-02-29"))).toBe("2029-02-28");
  });

  it("RF-MAN-21 (b): posponer o adelantar una ocurrencia no mueve las siguientes de una serie DUE", () => {
    const monthly: TaskRecurrence = { unit: "MONTH", every: 1, anchor: "DUE" };
    expect(computeNextDueDate(monthly, { ...at("2026-01-01"), dueDate: "2026-01-20" }, done("2026-01-21"))).toBe("2026-02-01");
    expect(computeNextDueDate(monthly, { anchorDate: "2026-01-01", seriesDate: "2026-10-01", dueDate: "2026-09-15" }, done("2026-09-15"))).toBe("2026-11-01");
  });

  it("RF-MAN-21 (a): al saltar, la de hoy todavía vale con anclaje DUE; con COMPLETION se cuenta desde la prevista o desde hoy", () => {
    const weekly: TaskRecurrence = { unit: "WEEK", every: 1, anchor: "DUE" };
    expect(computeNextDueDate(weekly, at("2026-03-02"), skipped("2026-03-09"))).toBe("2026-03-09");
    expect(computeNextDueDate({ unit: "WEEK", every: 1, anchor: "COMPLETION" }, at("2026-03-20"), skipped("2026-03-09"))).toBe("2026-03-27");
    expect(computeNextDueDate({ unit: "WEEK", every: 1, anchor: "COMPLETION" }, at("2026-03-01"), skipped("2026-03-09"))).toBe("2026-03-16");
  });

  it("RF-MAN-18 (b): rechaza un intervalo que no sea un entero mayor que cero", () => {
    for (const every of [0, -1, 1.5]) expect(() => computeNextDueDate({ unit: "DAY", every, anchor: "DUE" }, at("2026-01-01"), done("2026-01-01"))).toThrow(RangeError);
  });

  it("RNF-MAN-16 (invariante): la siguiente fecha es siempre posterior a la de realización y a la que se cierra", () => {
    for (const unit of ["DAY", "WEEK", "MONTH", "YEAR"] as const)
      for (const anchor of ["DUE", "COMPLETION"] as const)
        for (const every of [1, 2, 7])
          for (let offset = -45; offset <= 800; offset += 13) {
            const base = addToPlainDate("2023-12-31", { days: offset + 45 });
            const on = addToPlainDate(base, { days: offset });
            const next = computeNextDueDate({ unit, every, anchor }, at(base), done(on));
            expect(next > on).toBe(true);
            if (anchor === "DUE") expect(next > base).toBe(true);
          }
  });
});

describe("previsualización y plazos", () => {
  it("RF-MAN-18 (próximas fechas): se calculan desde el ancla; una puntual solo tiene una", () => {
    expect(previewDueDates({ unit: "MONTH", every: 1, anchor: "DUE" }, at("2027-01-31"), 3)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31"]);
    expect(previewDueDates(null, at("2027-01-31"), 3)).toEqual(["2027-01-31"]);
  });

  it("RF-MAN-26 (a): vencida es anterior a hoy, y los plazos son 7 y 30 días", () => {
    const today = "2026-06-10";
    expect(isOverdue("2026-06-09", today)).toBe(true);
    expect(isOverdue(today, today)).toBe(false);
    expect(isOverdue(null, today)).toBe(false);
    expect(["2026-06-09", "2026-06-10", "2026-06-17", "2026-06-18", "2026-07-10", "2026-07-11"].map((date) => taskBucket(date, today))).toEqual(["overdue", "week", "week", "month", "month", "later"]);
  });

  it("RF-MAN-24 (primera fecha): el próximo día 1 del mes sugerido o, sin mes, dentro de un periodo", () => {
    const yearly: TaskRecurrence = { unit: "YEAR", every: 1, anchor: "DUE" };
    expect(suggestFirstDueDate({ suggestedMonth: 10, recurrence: yearly }, "2026-06-10")).toBe("2026-10-01");
    expect(suggestFirstDueDate({ suggestedMonth: 4, recurrence: yearly }, "2026-06-10")).toBe("2027-04-01");
    expect(suggestFirstDueDate({ suggestedMonth: null, recurrence: { unit: "MONTH", every: 3, anchor: "COMPLETION" } }, "2026-06-10")).toBe("2026-09-10");
  });
});
