import { describe, expect, it } from "vitest";
import { nextDueDate } from "./recurrence";

describe("nextDueDate", () => {
  const dates = { dueDate: "2026-10-01", completedOn: "2026-10-20" };

  it("con ancla DUE suma a la fecha prevista", () => {
    expect(nextDueDate({ unit: "YEAR", every: 1, anchor: "DUE" }, dates)).toBe("2027-10-01");
  });

  it("con ancla COMPLETION suma a la fecha real", () => {
    expect(nextDueDate({ unit: "MONTH", every: 3, anchor: "COMPLETION" }, dates)).toBe("2027-01-20");
    expect(nextDueDate({ unit: "WEEK", every: 2, anchor: "COMPLETION" }, dates)).toBe("2026-11-03");
  });

  it("recorta al último día del mes", () => {
    expect(
      nextDueDate({ unit: "MONTH", every: 1, anchor: "DUE" }, { dueDate: "2026-01-31", completedOn: "2026-01-31" }),
    ).toBe("2026-02-28");
  });

  it("rechaza periodos no válidos", () => {
    expect(() => nextDueDate({ unit: "DAY", every: 0, anchor: "DUE" }, dates)).toThrow(RangeError);
  });
});
