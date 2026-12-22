import { describe, expect, it } from "vitest";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { addInterval, carePlanDue, dueStatus, type CarePlanFacts } from "./care-plan-schedule";

const day = (value: string) => value as PlainDate;
const plan = (extra: Partial<CarePlanFacts> = {}): CarePlanFacts => ({ intervalValue: 1, intervalUnit: "YEAR", baselineDoneOn: null, manualDueDate: null, ...extra });

describe("pautas preventivas", () => {
  it("RF-MAS-30: suma días, semanas, meses y años", () => {
    expect(addInterval(day("2026-03-10"), { intervalValue: 45, intervalUnit: "DAY" })).toBe("2026-04-24");
    expect(addInterval(day("2026-12-28"), { intervalValue: 2, intervalUnit: "WEEK" })).toBe("2027-01-11");
    expect(addInterval(day("2026-11-15"), { intervalValue: 3, intervalUnit: "MONTH" })).toBe("2027-02-15");
    expect(addInterval(day("2026-05-02"), { intervalValue: 3, intervalUnit: "YEAR" })).toBe("2029-05-02");
  });

  it("RF-MAS-30: un mes corto recorta el día 31 a su último día", () => {
    const month = { intervalValue: 1, intervalUnit: "MONTH" } as const;
    expect(addInterval(day("2027-01-31"), month)).toBe("2027-02-28");
    expect(addInterval(day("2028-01-31"), month)).toBe("2028-02-29");
    expect(addInterval(day("2026-03-31"), month)).toBe("2026-04-30");
    expect(addInterval(day("2026-07-31"), month)).toBe("2026-08-31");
  });

  it("RF-MAS-30: el 29 de febrero pasa al 28 los años que no lo tienen", () => {
    expect(addInterval(day("2028-02-29"), { intervalValue: 1, intervalUnit: "YEAR" })).toBe("2029-02-28");
    expect(addInterval(day("2028-02-29"), { intervalValue: 4, intervalUnit: "YEAR" })).toBe("2032-02-29");
  });

  it("RF-MAS-31: cuenta el registro más reciente, no el último que se apuntó", () => {
    const records = [{ doneOn: day("2026-05-01"), validUntil: null }, { doneOn: day("2024-05-01"), validUntil: null }];
    expect(carePlanDue(plan(), records)).toEqual({ lastDoneOn: "2026-05-01", nextDueDate: "2027-05-01" });
  });

  it("RF-MAS-31: la validez del registro manda sobre la periodicidad y, a igual día, la más larga", () => {
    const records = [{ doneOn: day("2026-05-01"), validUntil: day("2027-01-01") }, { doneOn: day("2026-05-01"), validUntil: day("2029-05-01") }, { doneOn: day("2026-05-01"), validUntil: null }];
    expect(carePlanDue(plan(), records).nextDueDate).toBe("2029-05-01");
  });

  it("RF-MAS-31: la última vez dicha a mano cuenta solo si es posterior a los registros", () => {
    const records = [{ doneOn: day("2026-05-01"), validUntil: null }];
    expect(carePlanDue(plan({ baselineDoneOn: day("2026-01-01") }), records).lastDoneOn).toBe("2026-05-01");
    expect(carePlanDue(plan({ baselineDoneOn: day("2026-06-01") }), records)).toEqual({ lastDoneOn: "2026-06-01", nextDueDate: "2027-06-01" });
  });

  it("RF-MAS-31: la próxima fecha puesta a mano manda; sin última vez ni fecha, no hay próxima", () => {
    expect(carePlanDue(plan({ baselineDoneOn: day("2026-06-01"), manualDueDate: day("2026-09-09") }), []).nextDueDate).toBe("2026-09-09");
    expect(carePlanDue(plan(), [])).toEqual({ lastDoneOn: null, nextDueDate: null });
  });

  it("RF-MAS-120: vence hoy no es vencido, y «pronto» incluye el último día del plazo", () => {
    const today = day("2026-06-10");
    expect(dueStatus(day("2026-06-09"), today)).toBe("OVERDUE");
    expect(dueStatus(today, today)).toBe("DUE_SOON");
    expect(dueStatus(day("2026-07-10"), today)).toBe("DUE_SOON");
    expect(dueStatus(day("2026-07-11"), today)).toBe("OK");
    expect(dueStatus(day("2026-06-18"), today, 7)).toBe("OK");
  });
});
