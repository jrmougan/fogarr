import { describe, expect, it } from "vitest";
import { careSlotsOn, isoWeekday, nextCareOccurrence } from "./care-schedule";

const TZ = "Europe/Madrid";
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const next = (task: Parameters<typeof nextCareOccurrence>[0], slot: string, from: string) => {
  const found = nextCareOccurrence(task, slot, new Date(from), TZ);
  return found && { date: found.date, at: found.at.toISOString() };
};

describe("ocurrencias de una rutina", () => {
  it("RF-MAS-100 a y b: toca los días marcados, a sus horas en orden", () => {
    const task = { daysOfWeek: [1, 3], timesOfDay: ["20:00", "08:00"] };
    // 2027-01-04 es lunes.
    expect(isoWeekday("2027-01-04")).toBe(1);
    expect(isoWeekday("2027-01-10")).toBe(7);
    expect(careSlotsOn(task, "2027-01-04")).toEqual(["08:00", "20:00"]);
    expect(careSlotsOn(task, "2027-01-05")).toEqual([]);
    expect(next(task, "08:00", "2027-01-04T07:00:00Z")).toEqual({ date: "2027-01-04", at: "2027-01-04T07:00:00.000Z" });
    expect(next(task, "08:00", "2027-01-04T07:00:00.001Z")).toEqual({ date: "2027-01-06", at: "2027-01-06T07:00:00.000Z" });
    // Un solo día: la semana siguiente.
    expect(next({ daysOfWeek: [1], timesOfDay: ["08:00"] }, "08:00", "2027-01-04T07:00:00.001Z")?.date).toBe("2027-01-11");
  });

  it("RF-MAS-100 a: el día es el del hogar, también pasada la medianoche", () => {
    const night = { daysOfWeek: [2], timesOfDay: ["00:15"] };
    // En UTC todavía es lunes.
    expect(next(night, "00:15", "2027-01-04T20:00:00Z")).toEqual({ date: "2027-01-05", at: "2027-01-04T23:15:00.000Z" });
  });

  it("RNF-MAS-05: con los cambios de hora, las 08:00 siguen siendo las 08:00 y cada día hay una sola", () => {
    const task = { daysOfWeek: EVERY_DAY, timesOfDay: ["08:00", "02:30"] };
    expect(next(task, "08:00", "2027-03-27T08:00:00Z")).toEqual({ date: "2027-03-28", at: "2027-03-28T06:00:00.000Z" });
    expect(next(task, "08:00", "2027-10-30T08:00:00Z")).toEqual({ date: "2027-10-31", at: "2027-10-31T07:00:00.000Z" });
    // La que se salta en primavera pasa a la hora siguiente; la que se repite en otoño, solo la primera.
    expect(next(task, "02:30", "2027-03-27T08:00:00Z")).toEqual({ date: "2027-03-28", at: "2027-03-28T01:30:00.000Z" });
    expect(next(task, "02:30", "2027-10-31T00:30:00.001Z")).toEqual({ date: "2027-11-01", at: "2027-11-01T01:30:00.000Z" });
  });
});
