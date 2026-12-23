import { describe, expect, it } from "vitest";
import { addToPlainDate, zonedInstant } from "@fogarr/core/lib/dates";
import { dosesOn, fixedTimes, followingDose, hasCloseTimes, isPlannedDose, isSequential, nextFixedDose, nextSequentialDose, unconfirmedAfterMinutes, type MedicationPlan } from "./medication-schedule";

// En 2027 la hora cambia en Europe/Madrid el 28 de marzo (de 02:00 a 03:00) y el 31 de octubre (de 03:00 a
// 02:00). Los instantes van en UTC, escritos a mano.

const TZ = "Europe/Madrid";
const at = (iso: string) => new Date(iso);
const iso = (value: Date | null) => value?.toISOString() ?? null;
const isos = (values: Date[]) => values.map((value) => value.toISOString());
const plan = (extra: Partial<MedicationPlan>): MedicationPlan => ({ schedule: "DAILY_TIMES", timesOfDay: [], intervalHours: null, intervalDays: null, startDate: "2027-01-10", endDate: null, firstDoseAt: null, ...extra });
const daily = (timesOfDay: string[], extra: Partial<MedicationPlan> = {}) => plan({ timesOfDay, ...extra });
const hours = (intervalHours: number, first: string, extra: Partial<MedicationPlan> = {}) => plan({ schedule: "EVERY_N_HOURS", intervalHours, firstDoseAt: at(first), startDate: "2027-01-10", ...extra });
const days = (intervalDays: number, first: string, extra: Partial<MedicationPlan> = {}) => plan({ schedule: "EVERY_N_DAYS", intervalDays, firstDoseAt: at(first), ...extra });

describe("horas de una pauta", () => {
  it("RF-MAS-41 b: cada N horas con N divisor de 24 son horas fijas desde la primera; si no, va de una en una", () => {
    expect(fixedTimes(hours(8, "2027-01-10T06:00:00Z"), TZ)).toEqual(["07:00", "15:00", "23:00"]);
    expect(fixedTimes(hours(6, "2027-01-10T21:30:00Z"), TZ)).toEqual(["04:30", "10:30", "16:30", "22:30"]);
    expect(isSequential(hours(24, "2027-01-10T06:00:00Z"), TZ)).toBe(false);
    for (const n of [5, 7, 10, 36, 48]) expect(isSequential(hours(n, "2027-01-10T06:00:00Z"), TZ), String(n)).toBe(true);
    // Cada hora no caben las series: también de una en una.
    expect(isSequential(hours(1, "2027-01-10T06:00:00Z"), TZ)).toBe(true);
    expect(isSequential(days(2, "2027-01-10T06:00:00Z"), TZ)).toBe(true);
  });

  it("RF-MAS-41 c: «si hace falta» no tiene ninguna toma prevista", () => {
    const plain = plan({ schedule: "AS_NEEDED" });
    expect(fixedTimes(plain, TZ)).toBeNull();
    expect(isSequential(plain, TZ)).toBe(false);
    expect(dosesOn(plain, "2027-01-11", TZ)).toEqual([]);
    expect(nextSequentialDose(plain, at("2027-01-11T00:00:00Z"), TZ)).toBeNull();
  });

  it("RF-MAS-40 c: dos horas a menos de cinco minutos no valen, tampoco a los dos lados de la medianoche", () => {
    expect(hasCloseTimes(["08:00", "08:04"])).toBe(true);
    expect(hasCloseTimes(["08:00", "08:05"])).toBe(false);
    expect(hasCloseTimes(["23:58", "00:01"])).toBe(true);
    expect(hasCloseTimes(["08:00"])).toBe(false);
  });
});

describe("tratamientos que cruzan la medianoche o terminan", () => {
  it("RF-MAS-41 a: la toma de las 00:30 es del día siguiente, y el último día cuenta entero", () => {
    const night = daily(["23:30", "00:30"], { startDate: "2027-01-10", endDate: "2027-01-11" });
    expect(isos(dosesOn(night, "2027-01-10", TZ))).toEqual(["2027-01-09T23:30:00.000Z", "2027-01-10T22:30:00.000Z"]);
    expect(iso(nextFixedDose(night, "00:30", at("2027-01-10T20:00:00Z"), TZ))).toBe("2027-01-10T23:30:00.000Z");
    expect(iso(nextFixedDose(night, "23:30", at("2027-01-11T20:00:00Z"), TZ))).toBe("2027-01-11T22:30:00.000Z");
    // Pasada la última, no hay más.
    expect(nextFixedDose(night, "23:30", at("2027-01-11T22:30:00.001Z"), TZ)).toBeNull();
    expect(nextFixedDose(night, "00:30", at("2027-01-11T20:00:00Z"), TZ)).toBeNull();
    expect(dosesOn(night, "2027-01-12", TZ)).toEqual([]);
  });

  it("RF-MAS-41 b: cada 8 horas, el primer día no tiene tomas anteriores a la primera", () => {
    const own = hours(8, "2027-01-10T13:00:00Z", { endDate: "2027-01-11" });
    expect(isos(dosesOn(own, "2027-01-10", TZ))).toEqual(["2027-01-10T13:00:00.000Z", "2027-01-10T21:00:00.000Z"]);
    expect(isos(dosesOn(own, "2027-01-11", TZ))).toEqual(["2027-01-11T05:00:00.000Z", "2027-01-11T13:00:00.000Z", "2027-01-11T21:00:00.000Z"]);
    expect(iso(nextFixedDose(own, "06:00", at("2027-01-10T04:00:00Z"), TZ))).toBe("2027-01-11T05:00:00.000Z");
  });

  it("RF-MAS-41 b: de una en una cruza la medianoche y se acaba con el tratamiento", () => {
    const ten = hours(10, "2027-01-10T19:00:00Z", { endDate: "2027-01-11" });
    expect(iso(followingDose(ten, at("2027-01-10T19:00:00Z"), TZ))).toBe("2027-01-11T05:00:00.000Z");
    expect(iso(followingDose(ten, at("2027-01-11T05:00:00Z"), TZ))).toBe("2027-01-11T15:00:00.000Z");
    expect(followingDose(ten, at("2027-01-11T15:00:00Z"), TZ)).toBeNull();
    expect(isos(dosesOn(ten, "2027-01-11", TZ))).toEqual(["2027-01-11T05:00:00.000Z", "2027-01-11T15:00:00.000Z"]);
    expect(isPlannedDose(ten, at("2027-01-11T05:00:00Z"), TZ)).toBe(true);
    expect(isPlannedDose(ten, at("2027-01-11T05:01:00Z"), TZ)).toBe(false);
  });

  it("RF-MAS-43: al reanudar, la siguiente de una en una sigue la serie de la primera toma", () => {
    expect(iso(nextSequentialDose(hours(10, "2027-01-10T19:00:00Z"), at("2027-01-12T12:00:00Z"), TZ))).toBe("2027-01-12T21:00:00.000Z");
    expect(iso(nextSequentialDose(days(3, "2027-01-10T07:00:00Z"), at("2027-01-13T07:00:00.001Z"), TZ))).toBe("2027-01-16T07:00:00.000Z");
    expect(iso(nextSequentialDose(days(3, "2027-01-10T07:00:00Z"), at("2027-01-13T07:00:00Z"), TZ))).toBe("2027-01-13T07:00:00.000Z");
    expect(nextSequentialDose(days(3, "2027-01-10T07:00:00Z", { endDate: "2027-01-12" }), at("2027-01-11T00:00:00Z"), TZ)).toBeNull();
  });
});

describe("cambio de hora", () => {
  it("RNF-MAS-04: una hora fija es de pared: sigue siendo la misma tras los dos cambios", () => {
    const morning = daily(["08:00"]);
    expect(isos(["2027-03-27", "2027-03-28", "2027-10-30", "2027-10-31"].flatMap((day) => dosesOn(morning, day as never, TZ)))).toEqual([
      "2027-03-27T07:00:00.000Z",
      "2027-03-28T06:00:00.000Z",
      "2027-10-30T06:00:00.000Z",
      "2027-10-31T07:00:00.000Z",
    ]);
  });

  it("RNF-MAS-04: la hora que el cambio de primavera se salta cae en la siguiente; si allí ya hay otra, es una sola toma", () => {
    expect(isos(dosesOn(daily(["02:30"]), "2027-03-28", TZ))).toEqual(["2027-03-28T01:30:00.000Z"]);
    expect(isos(dosesOn(daily(["02:30", "03:30"]), "2027-03-28", TZ))).toEqual(["2027-03-28T01:30:00.000Z"]);
    expect(dosesOn(daily(["02:30", "03:30"]), "2027-03-29", TZ)).toHaveLength(2);
  });

  it("RNF-MAS-04: la hora que el cambio de otoño repite es una sola toma, la primera", () => {
    const night = daily(["02:30"]);
    expect(isos(dosesOn(night, "2027-10-31", TZ))).toEqual(["2027-10-31T00:30:00.000Z"]);
    expect(iso(nextFixedDose(night, "02:30", at("2027-10-31T00:30:00.001Z"), TZ))).toBe("2027-11-01T01:30:00.000Z");
  });

  it("RNF-MAS-04: cada 10 horas son diez horas de reloj; cada 2 días, la misma hora de pared", () => {
    expect(iso(followingDose(hours(10, "2027-03-20T08:00:00Z"), at("2027-03-27T20:00:00Z"), TZ))).toBe("2027-03-28T06:00:00.000Z");
    const every2 = days(2, "2027-03-27T07:00:00Z", { startDate: "2027-03-27" });
    expect(iso(followingDose(every2, at("2027-03-27T07:00:00Z"), TZ))).toBe("2027-03-29T06:00:00.000Z");
    // La que el cambio movió vuelve a su hora la vez siguiente.
    const early = days(1, "2027-03-27T01:30:00Z", { startDate: "2027-03-27" });
    const moved = followingDose(early, at("2027-03-27T01:30:00Z"), TZ) as Date;
    expect(iso(moved)).toBe("2027-03-28T01:30:00.000Z");
    expect(iso(followingDose(early, moved, TZ))).toBe("2027-03-29T00:30:00.000Z");
  });

  it("RNF-MAS-04: ningún día del año pierde ni repite una toma, y `nextFixedDose` recorre justo las previstas", () => {
    const times = ["00:30", "02:30", "08:00", "23:45"];
    const own = daily(times, { startDate: "2027-01-01", endDate: "2027-12-31" });
    const planned: number[] = [];
    for (let day = "2027-01-01" as MedicationPlan["startDate"]; day <= "2027-12-31"; day = addToPlainDate(day, { days: 1 })) planned.push(...dosesOn(own, day, TZ).map(Number));
    expect(planned).toHaveLength(365 * 4);
    const walked = times.flatMap((time) => {
      const found: number[] = [];
      for (let next = nextFixedDose(own, time, zonedInstant("2027-01-01", "00:00", TZ), TZ); next; next = nextFixedDose(own, time, new Date(next.getTime() + 1), TZ)) found.push(next.getTime());
      return found;
    });
    expect(walked.sort((a, b) => a - b)).toEqual(planned);
    expect(planned.every((instant) => isPlannedDose(own, new Date(instant), TZ))).toBe(true);
    // Plazo propio: son 1460 tomas calculadas de dos formas (0,4 s a solas y hasta 1,6 s en el CI).
  }, 30_000);
});

describe("margen de una toma sin confirmar", () => {
  it("RF-MAS-46 a: hasta la siguiente toma de la misma medicación, también tras la medianoche; como mucho, una semana", () => {
    const own = daily(["08:00", "14:00", "22:00"]);
    expect(["08:00", "14:00", "22:00"].map((time) => unconfirmedAfterMinutes(own, time, TZ))).toEqual([360, 480, 600]);
    expect(unconfirmedAfterMinutes(daily(["08:00"]), "08:00", TZ)).toBe(1_440);
    expect(unconfirmedAfterMinutes(hours(10, "2027-01-10T19:00:00Z"), null, TZ)).toBe(600);
    expect(unconfirmedAfterMinutes(days(30, "2027-01-10T19:00:00Z"), null, TZ)).toBe(7 * 1_440);
  });
});
