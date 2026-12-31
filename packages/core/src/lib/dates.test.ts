import { describe, expect, it } from "vitest";
import {
  addToPlainDate,
  comparePlainDate,
  formatPlainDate,
  isPlainDate,
  monthRange,
  startOfDayUtc,
  toPlainDate,
  todayIn,
  toPlainTime,
  zonedInstant,
} from "./dates";

const MADRID = "Europe/Madrid";

describe("toPlainDate / todayIn", () => {
  it("usa la zona del hogar, no la del servidor", () => {
    // 23:30 UTC del día 7 ya es día 8 en Madrid (UTC+1 en invierno).
    const now = new Date("2026-12-07T23:30:00.000Z");
    expect(todayIn(MADRID, now)).toBe("2026-12-08");
    expect(todayIn("UTC", now)).toBe("2026-12-07");
    expect(toPlainDate(now, "America/New_York")).toBe("2026-12-07");
  });
});

describe("startOfDayUtc", () => {
  it("devuelve el inicio del día en la zona (invierno y verano)", () => {
    expect(startOfDayUtc("2026-12-07", MADRID).toISOString()).toBe("2026-12-06T23:00:00.000Z");
    expect(startOfDayUtc("2026-07-01", MADRID).toISOString()).toBe("2026-06-30T22:00:00.000Z");
  });
});

describe("zonedInstant / toPlainTime", () => {
  it("la misma hora de pared en invierno y en verano son instantes distintos", () => {
    expect(zonedInstant("2026-12-07", "09:00", MADRID).toISOString()).toBe("2026-12-07T08:00:00.000Z");
    expect(zonedInstant("2026-07-01", "09:00", MADRID).toISOString()).toBe("2026-07-01T07:00:00.000Z");
    expect(toPlainTime(new Date("2026-07-01T07:00:00.000Z"), MADRID)).toBe("09:00");
  });

  it("cambio de hora: una hora que no existe se adelanta y una repetida es la primera", () => {
    expect(zonedInstant("2027-03-28", "02:30", MADRID).toISOString()).toBe("2027-03-28T01:30:00.000Z");
    expect(zonedInstant("2026-10-25", "02:30", MADRID).toISOString()).toBe("2026-10-25T00:30:00.000Z");
  });

  it("rechaza horas mal formadas", () => {
    expect(() => zonedInstant("2026-12-07", "24:00", MADRID)).toThrow(RangeError);
    expect(() => zonedInstant("2026-12-07", "9:00", MADRID)).toThrow(RangeError);
  });
});

describe("monthRange", () => {
  it("es semiabierto [inicio, fin) en UTC", () => {
    const { start, end } = monthRange("2026-12", MADRID);
    expect(start.toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-31T23:00:00.000Z");
  });

  it("rechaza meses mal formados", () => {
    expect(() => monthRange("2026-1", MADRID)).toThrow(RangeError);
  });
});

describe("addToPlainDate", () => {
  it("recorta al último día del mes", () => {
    expect(addToPlainDate("2026-01-31", { months: 1 })).toBe("2026-02-28");
    expect(addToPlainDate("2028-01-31", { months: 1 })).toBe("2028-02-29");
    expect(addToPlainDate("2028-02-29", { years: 1 })).toBe("2029-02-28");
  });

  it("suma días, semanas y cruza de año", () => {
    expect(addToPlainDate("2026-12-31", { days: 1 })).toBe("2027-01-01");
    expect(addToPlainDate("2026-12-07", { weeks: 1 })).toBe("2026-12-14");
    expect(addToPlainDate("2026-03-15", { months: -3 })).toBe("2025-12-15");
  });
});

describe("comparePlainDate / isPlainDate / formatPlainDate", () => {
  it("compara como cadenas", () => {
    expect(comparePlainDate("2026-12-07", "2026-12-08")).toBeLessThan(0);
    expect(comparePlainDate("2026-12-07", "2026-12-07")).toBe(0);
  });

  it("valida el formato y el calendario", () => {
    expect(isPlainDate("2026-02-28")).toBe(true);
    expect(isPlainDate("2026-02-30")).toBe(false);
    expect(isPlainDate("0000-01-01")).toBe(false);
    expect(isPlainDate("07/12/2026")).toBe(false);
  });

  it("formatea sin desplazar el día", () => {
    expect(formatPlainDate("2026-12-07", "es", { day: "numeric", month: "long", year: "numeric" })).toBe(
      "7 de diciembre de 2026",
    );
  });
});
