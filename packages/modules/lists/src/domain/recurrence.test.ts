import { describe, expect, it } from "vitest";
import { firstRunFrom, nextRunAfter, nextRunWhenSaved } from "./recurrence";

describe("RF-LIS-22: cuándo toca una lista recurrente", () => {
  it("CA1: una mensual del día 31 se recorta al último día del mes y conserva el ancla", () => {
    const rule = { unit: "MONTH", every: 1, anchorDate: "2027-01-31" } as const;
    expect(nextRunAfter(rule, "2027-01-31")).toBe("2027-02-28");
    expect(nextRunAfter(rule, "2027-02-28")).toBe("2027-03-31");
    expect(nextRunAfter(rule, "2028-01-31")).toBe("2028-02-29");
  });

  it("CA1: cada dos semanas y cada tres días, siempre contando desde el ancla", () => {
    expect(nextRunAfter({ unit: "WEEK", every: 2, anchorDate: "2027-01-04" }, "2027-01-04")).toBe("2027-01-18");
    expect(firstRunFrom({ unit: "DAY", every: 3, anchorDate: "2027-01-01" }, "2027-01-08")).toBe("2027-01-10");
    expect(firstRunFrom({ unit: "DAY", every: 3, anchorDate: "2027-01-01" }, "2027-01-07")).toBe("2027-01-07");
  });

  it("CA3: tras una parada de años salta a la primera que aún no ha llegado", () => {
    expect(nextRunAfter({ unit: "DAY", every: 1, anchorDate: "2020-01-01" }, "2027-06-15")).toBe("2027-06-16");
    expect(nextRunAfter({ unit: "WEEK", every: 1, anchorDate: "2020-01-06" }, "2027-06-15")).toBe("2027-06-21");
  });

  it("CA2: con el ancla hoy, antes de las 06:00 toca hoy; después, la siguiente; con el ancla en el futuro, ese día", () => {
    const rule = { unit: "WEEK", every: 1, anchorDate: "2027-01-04" } as const;
    expect(nextRunWhenSaved(rule, "2027-01-04", "05:59")).toBe("2027-01-04");
    expect(nextRunWhenSaved(rule, "2027-01-04", "06:00")).toBe("2027-01-11");
    expect(nextRunWhenSaved(rule, "2027-01-01", "12:00")).toBe("2027-01-04");
  });
});
