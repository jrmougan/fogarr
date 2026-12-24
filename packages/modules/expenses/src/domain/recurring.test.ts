import { describe, expect, it } from "vitest";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { anchorDayOf, dueOccurrences, editedAnchor, isPastEnd, MAX_OCCURRENCES_PER_RUN, nextOccurrenceAfter, normalizeRecurrence, occurrenceDate, recreateStartBounds, RecurrenceError, resumeDate, upcomingDates, type RecurrenceRule } from "./recurring";

const day = (value: string) => value as PlainDate;
const rule = (unit: RecurrenceRule["unit"], startDate: string, every = 1, endDate: string | null = null): RecurrenceRule => ({ unit, every, startDate: day(startDate), endDate: endDate === null ? null : day(endDate) });
const first = (value: RecurrenceRule, count: number) => Array.from({ length: count }, (_, index) => occurrenceDate(value, index));
const active = (value: RecurrenceRule, nextRunDate: string) => ({ ...value, status: "ACTIVE", nextRunDate: day(nextRunDate) });

describe("gastos recurrentes: fechas de una serie", () => {
  it("RF-GAS-51 CA1: una serie mensual creada el día 7 cae el día 7 de cada mes, también al cambiar de año", () => {
    expect(first(rule("MONTH", "2026-11-07"), 4)).toEqual(["2026-11-07", "2026-12-07", "2027-01-07", "2027-02-07"]);
  });

  it.each([
    // [ancla, primeras ocurrencias]
    ["2026-01-31", ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31", "2026-06-30", "2026-07-31", "2026-08-31", "2026-09-30", "2026-10-31", "2026-11-30", "2026-12-31", "2027-01-31"]],
    ["2026-01-30", ["2026-01-30", "2026-02-28", "2026-03-30", "2026-04-30", "2026-05-30"]],
    ["2026-01-29", ["2026-01-29", "2026-02-28", "2026-03-29", "2026-04-29"]],
    // Año bisiesto: febrero llega al 29.
    ["2028-01-31", ["2028-01-31", "2028-02-29", "2028-03-31", "2028-04-30"]],
    ["2028-01-30", ["2028-01-30", "2028-02-29", "2028-03-30"]],
    ["2027-12-29", ["2027-12-29", "2028-01-29", "2028-02-29", "2028-03-29"]],
    // 2100 no es bisiesto; 2000 sí lo fue.
    ["2100-01-31", ["2100-01-31", "2100-02-28", "2100-03-31"]],
    ["2000-01-31", ["2000-01-31", "2000-02-29", "2000-03-31"]],
    // Anclada a un mes corto: no «sube» al 31 después.
    ["2026-02-28", ["2026-02-28", "2026-03-28", "2026-04-28"]],
    ["2026-04-30", ["2026-04-30", "2026-05-30", "2026-06-30", "2026-07-30"]],
  ])("RF-GAS-51 CA2: mensual anclada a %s: fin de mes recortado y sin deriva", (anchor, expected) => {
    expect(first(rule("MONTH", anchor), expected.length)).toEqual(expected);
  });

  it("RF-GAS-51 CA2: «cada N meses» también se calcula desde el ancla (31 de agosto, cada 3 y cada 6 meses)", () => {
    expect(first(rule("MONTH", "2026-08-31", 3), 5)).toEqual(["2026-08-31", "2026-11-30", "2027-02-28", "2027-05-31", "2027-08-31"]);
    expect(first(rule("MONTH", "2027-08-31", 6), 3)).toEqual(["2027-08-31", "2028-02-29", "2028-08-31"]);
  });

  it("RF-GAS-51: una serie semanal cae cada 7 días, a caballo entre meses, años y el 29 de febrero", () => {
    expect(first(rule("WEEK", "2026-12-21"), 4)).toEqual(["2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11"]);
    expect(first(rule("WEEK", "2028-02-22"), 3)).toEqual(["2028-02-22", "2028-02-29", "2028-03-07"]);
    expect(first(rule("WEEK", "2026-12-21", 2), 3)).toEqual(["2026-12-21", "2027-01-04", "2027-01-18"]);
  });

  it("RF-GAS-51: el cambio de hora no mueve una ocurrencia de día (son fechas civiles: la semana del 29 de marzo y la del 25 de octubre tienen siete días)", () => {
    // En Europe/Madrid, el 29-03-2026 dura 23 horas y el 25-10-2026, 25.
    expect(first(rule("WEEK", "2026-03-22"), 3)).toEqual(["2026-03-22", "2026-03-29", "2026-04-05"]);
    expect(first(rule("WEEK", "2026-10-18"), 3)).toEqual(["2026-10-18", "2026-10-25", "2026-11-01"]);
  });

  it("RF-GAS-51: una serie anual repite el día y el mes; la del 29 de febrero cae el 28 los años no bisiestos y vuelve al 29", () => {
    expect(first(rule("YEAR", "2026-12-10"), 3)).toEqual(["2026-12-10", "2027-12-10", "2028-12-10"]);
    expect(first(rule("YEAR", "2028-02-29"), 5)).toEqual(["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]);
    expect(first(rule("YEAR", "2028-02-29", 2), 3)).toEqual(["2028-02-29", "2030-02-28", "2032-02-29"]);
  });

  it("RF-GAS-51: el día de anclaje es el del ancla en las mensuales y anuales; una semanal no tiene", () => {
    expect(anchorDayOf("MONTH", day("2026-01-31"))).toBe(31);
    expect(anchorDayOf("YEAR", day("2028-02-29"))).toBe(29);
    expect(anchorDayOf("WEEK", day("2026-01-31"))).toBeNull();
    expect(() => anchorDayOf("MONTH", day("2026-02-30"))).toThrow(RangeError);
  });

  it("RF-GAS-51: la siguiente ocurrencia es la primera estrictamente posterior, se parta de una ocurrencia o de cualquier otro día", () => {
    const monthly = rule("MONTH", "2026-01-31");
    expect(nextOccurrenceAfter(monthly, day("2026-01-31"))).toBe("2026-02-28");
    expect(nextOccurrenceAfter(monthly, day("2026-02-28"))).toBe("2026-03-31");
    expect(nextOccurrenceAfter(monthly, day("2026-02-27"))).toBe("2026-02-28");
    expect(nextOccurrenceAfter(monthly, day("2026-03-01"))).toBe("2026-03-31");
    expect(nextOccurrenceAfter(monthly, day("2025-06-01"))).toBe("2026-01-31");
    expect(nextOccurrenceAfter(monthly, day("2036-01-31"))).toBe("2036-02-29");
    expect(nextOccurrenceAfter(rule("WEEK", "2026-12-21"), day("2026-12-27"))).toBe("2026-12-28");
    expect(nextOccurrenceAfter(rule("WEEK", "2026-12-21", 3), day("2027-03-01"))).toBe("2027-03-15");
    expect(nextOccurrenceAfter(rule("YEAR", "2028-02-29"), day("2029-02-28"))).toBe("2030-02-28");
    expect(nextOccurrenceAfter(rule("YEAR", "2028-02-29"), day("2031-12-31"))).toBe("2032-02-29");
    expect(nextOccurrenceAfter(rule("MONTH", "2026-08-31", 3), day("2027-02-28"))).toBe("2027-05-31");
  });

  it("RF-GAS-51: recorrer una serie con `nextOccurrenceAfter` da las mismas fechas que calcularlas desde el ancla (20 años, todas las unidades)", () => {
    for (const value of [rule("MONTH", "2024-01-31"), rule("MONTH", "2024-02-29", 5), rule("WEEK", "2024-02-29", 2), rule("YEAR", "2024-02-29"), rule("MONTH", "2023-12-30", 11)]) {
      const count = value.unit === "YEAR" ? 20 : 240;
      const expected = first(value, count);
      const walked = [value.startDate];
      while (walked.length < count) walked.push(nextOccurrenceAfter(value, walked.at(-1) as PlainDate) as PlainDate);
      expect(walked).toEqual(expected);
    }
  });

  it("RF-GAS-51 (fin de serie): pasada la fecha de fin no hay más ocurrencias; la del propio día de fin sí cuenta", () => {
    const ending = rule("MONTH", "2026-01-31", 1, "2026-03-31");
    expect(nextOccurrenceAfter(ending, day("2026-02-28"))).toBe("2026-03-31");
    expect(nextOccurrenceAfter(ending, day("2026-03-31"))).toBeNull();
    expect(nextOccurrenceAfter(rule("MONTH", "2026-01-31", 1, "2026-03-30"), day("2026-02-28"))).toBeNull();
    expect(isPastEnd({ endDate: day("2026-03-30"), nextRunDate: day("2026-03-31") })).toBe(true);
    expect(isPastEnd({ endDate: day("2026-03-31"), nextRunDate: day("2026-03-31") })).toBe(false);
    expect(isPastEnd({ endDate: null, nextRunDate: day("2099-01-01") })).toBe(false);
  });

  it("RF-GAS-51: la regla que llega de fuera se valida (unidad conocida, «cada N» de 1 a 99)", () => {
    expect(normalizeRecurrence({ unit: "MONTH" })).toEqual({ unit: "MONTH", every: 1 });
    expect(normalizeRecurrence({ unit: "WEEK", every: 2 })).toEqual({ unit: "WEEK", every: 2 });
    for (const bad of [{ unit: "DAY" }, { unit: "MONTH", every: 0 }, { unit: "MONTH", every: 100 }, { unit: "MONTH", every: 1.5 }, { unit: "" }]) {
      expect(() => normalizeRecurrence(bad), JSON.stringify(bad)).toThrow(RecurrenceError);
    }
  });
});

describe("gastos recurrentes: ocurrencias vencidas", () => {
  it("RF-GAS-51 CA1: nada vence antes de su fecha; el mismo día sí", () => {
    const series = active(rule("MONTH", "2026-11-07"), "2026-12-07");
    expect(dueOccurrences(series, day("2026-12-06"))).toEqual({ dates: [], following: [] });
    expect(dueOccurrences(series, day("2026-12-07"))).toEqual({ dates: ["2026-12-07"], following: ["2027-01-07"] });
    expect(dueOccurrences(series, day("2027-01-06"))).toEqual({ dates: ["2026-12-07"], following: ["2027-01-07"] });
  });

  it("RF-GAS-51 CA4: tras un parón se recuperan todas las atrasadas, cada una con su fecha programada y su fin de mes", () => {
    const series = active(rule("MONTH", "2026-01-31"), "2026-02-28");
    expect(dueOccurrences(series, day("2026-06-15"))).toEqual({
      dates: ["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"],
      following: ["2026-03-31", "2026-04-30", "2026-05-31", "2026-06-30"],
    });
  });

  it("RF-GAS-51 CA4: como mucho 60 por serie y ejecución; la siguiente ejecución sigue donde quedó", () => {
    const series = active(rule("WEEK", "2020-01-06"), "2020-01-13");
    const run = dueOccurrences(series, day("2026-12-10"));
    expect(MAX_OCCURRENCES_PER_RUN).toBe(60);
    expect(run.dates).toHaveLength(60);
    expect(run.dates[0]).toBe("2020-01-13");
    expect(run.dates.at(-1)).toBe("2021-03-01");
    expect(run.following.at(-1)).toBe("2021-03-08");
    const second = dueOccurrences({ ...series, nextRunDate: run.following.at(-1) as PlainDate }, day("2026-12-10"));
    expect(second.dates[0]).toBe("2021-03-08");
    expect(second.dates).toHaveLength(60);
    expect(dueOccurrences(series, day("2026-12-10"), 3).dates).toEqual(["2020-01-13", "2020-01-20", "2020-01-27"]);
  });

  it("RF-GAS-51 (pausas): una serie pausada o terminada no vence nunca, por atrasada que esté", () => {
    const series = active(rule("MONTH", "2026-01-31"), "2026-02-28");
    expect(dueOccurrences({ ...series, status: "PAUSED" }, day("2026-12-10")).dates).toEqual([]);
    expect(dueOccurrences({ ...series, status: "ENDED" }, day("2026-12-10")).dates).toEqual([]);
    expect(dueOccurrences({ ...series, status: "OTRO" }, day("2026-12-10")).dates).toEqual([]);
  });

  it("RF-GAS-51 (fin de serie): las atrasadas llegan hasta la fecha de fin, incluida, y la última deja la serie sin siguiente", () => {
    const series = active(rule("MONTH", "2026-01-31", 1, "2026-04-30"), "2026-02-28");
    expect(dueOccurrences(series, day("2026-12-10"))).toEqual({ dates: ["2026-02-28", "2026-03-31", "2026-04-30"], following: ["2026-03-31", "2026-04-30", null] });
    // Una serie cuya próxima fecha ya pasa del fin no crea nada.
    expect(dueOccurrences({ ...series, nextRunDate: day("2026-05-31") }, day("2026-12-10")).dates).toEqual([]);
  });
});

describe("gastos recurrentes: gestión de una serie", () => {
  const monthly = { ...rule("MONTH", "2025-12-31"), anchorDay: 31, nextRunDate: day("2026-02-28") };

  it("RF-GAS-52 CA1: al reanudar, sigue en su primera fecha de hoy en adelante; la de hoy y una posterior se conservan", () => {
    expect(resumeDate(monthly, day("2026-02-27"))).toBe("2026-02-28");
    expect(resumeDate(monthly, day("2026-02-28"))).toBe("2026-02-28");
    expect(resumeDate(monthly, day("2026-03-01"))).toBe("2026-03-31");
    expect(resumeDate(monthly, day("2026-04-30"))).toBe("2026-04-30");
  });

  it("RF-GAS-52 CA1: sin fechas hasta su fin, no hay desde dónde reanudar; el propio día de fin sí vale", () => {
    const ending = { ...monthly, endDate: day("2026-04-30") };
    expect(resumeDate(ending, day("2026-04-30"))).toBe("2026-04-30");
    expect(resumeDate(ending, day("2026-05-01"))).toBeNull();
    expect(resumeDate({ ...monthly, endDate: day("2026-02-27") }, day("2026-01-01"))).toBeNull();
  });

  it("RF-GAS-52: con la misma regla el ancla no cambia; con otra se cuenta desde la próxima fecha y una del 31 sigue siendo del 31", () => {
    expect(editedAnchor(monthly, { unit: "MONTH", every: 1 })).toEqual({ startDate: "2025-12-31", anchorDay: 31 });
    const changed = { ...rule("MONTH", "2025-12-31", 2), ...editedAnchor(monthly, { unit: "MONTH", every: 2 }) };
    expect(first(changed, 4)).toEqual(["2026-02-28", "2026-04-30", "2026-06-30", "2026-08-31"]);
    // Y al volver a cada mes, también.
    const back = editedAnchor({ ...changed, nextRunDate: day("2026-04-30") }, { unit: "MONTH", every: 1 });
    expect(first({ ...rule("MONTH", "2025-12-31"), ...back }, 3)).toEqual(["2026-04-30", "2026-05-31", "2026-06-30"]);
    expect(editedAnchor(monthly, { unit: "WEEK", every: 1 })).toEqual({ startDate: "2026-02-28", anchorDay: null });
    expect(editedAnchor(monthly, { unit: "YEAR", every: 1 })).toEqual({ startDate: "2026-02-28", anchorDay: 31 });
  });

  it("RF-GAS-52 CA2: las próximas fechas van desde el rango pedido, sin las atrasadas, hasta el fin de la serie y con un máximo; solo de una serie activa", () => {
    const series = { ...monthly, status: "ACTIVE", endDate: day("2026-06-30") };
    expect(upcomingDates(series, day("2026-01-01"), day("2026-04-30"), 100)).toEqual(["2026-02-28", "2026-03-31", "2026-04-30"]);
    expect(upcomingDates(series, day("2026-04-01"), day("2027-01-01"), 100)).toEqual(["2026-04-30", "2026-05-31", "2026-06-30"]);
    expect(upcomingDates(series, day("2026-04-01"), day("2027-01-01"), 2)).toEqual(["2026-04-30", "2026-05-31"]);
    expect(upcomingDates(series, day("2026-07-01"), day("2027-01-01"), 100)).toEqual([]);
    expect(upcomingDates({ ...series, status: "PAUSED" }, day("2026-01-01"), day("2026-12-31"), 100)).toEqual([]);
    expect(upcomingDates({ ...active(rule("WEEK", "2020-01-06"), "2020-01-13") }, day("2026-01-01"), day("2027-01-01"), 1_000)).toHaveLength(52);
  });
});

describe("cambios de regla y pausas largas", () => {
  it("RF-GAS-52 CA3: el día 31 se conserva de meses a años y de vuelta, con la próxima en febrero; por semanas se pierde", () => {
    const monthly = { unit: "MONTH" as const, every: 1, startDate: "2026-12-31", anchorDay: 31, endDate: null, nextRunDate: "2027-02-28" };
    const yearly = editedAnchor(monthly, { unit: "YEAR", every: 1 });
    expect(yearly).toEqual({ startDate: "2027-02-28", anchorDay: 31 });
    const back = editedAnchor({ ...monthly, ...yearly, unit: "YEAR" }, { unit: "MONTH", every: 1 });
    expect(nextOccurrenceAfter({ unit: "MONTH", every: 1, ...back }, "2027-02-28")).toBe("2027-03-31");
    const weekly = editedAnchor(monthly, { unit: "WEEK", every: 1 });
    expect(editedAnchor({ ...monthly, ...weekly, unit: "WEEK" }, { unit: "MONTH", every: 1 }).anchorDay).toBe(28);
  });

  it("RF-GAS-51 CA12, RF-GAS-52 CA1: la fecha propuesta de una serie en pausa siempre vale, aunque pase de un año", () => {
    const proposed = resumeDate({ unit: "YEAR", every: 2, startDate: "2024-03-01", anchorDay: 1, endDate: null, nextRunDate: "2026-03-01" }, "2026-12-24");
    expect(proposed).toBe("2028-03-01");
    expect(recreateStartBounds("2026-03-01", "2026-12-24", proposed)).toEqual({ min: "2026-03-01", max: "2028-03-01" });
    expect(recreateStartBounds("2026-03-01", "2026-12-24")).toEqual({ min: "2026-03-01", max: "2027-12-24" });
  });
});
