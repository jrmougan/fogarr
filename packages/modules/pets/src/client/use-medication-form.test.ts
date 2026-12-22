import { describe, expect, it } from "vitest";
import type { Medication, TodayItem } from "../domain/types";
import { asksAgainToday, changesSchedule, medicationCreateInput, medicationProblem, medicationToDraft, medicationUpdateInput, newMedicationDraft, previewSchedule, type MedicationDraft } from "./use-medication-form";

const ZONE = "Europe/Madrid";
const draft = (overrides: Partial<MedicationDraft> = {}): MedicationDraft => ({ ...newMedicationDraft("2026-12-22"), name: "Pastilla A", times: ["20:00", "08:00"], ...overrides });
const NOW = new Date("2026-12-22T10:00:00.000Z");
const iso = (dates: Date[] | undefined) => dates?.map((date) => date.toISOString());

const medication: Medication = {
  id: "d1", petId: "p1", petName: "Kira", name: "Pastilla A", reason: null, dose: "½ comprimido", route: null, schedule: "EVERY_N_HOURS", timesOfDay: [], intervalHours: 10, intervalDays: null,
  startDate: "2026-12-20", firstDoseAt: "2026-12-20T07:00:00.000Z", endDate: null, withFood: true, instructions: null, status: "ACTIVE", visitId: null, nextDoseAt: null, unconfirmedCount: 0,
  createdByMemberId: "m1", createdAt: "2026-12-20T07:00:00.000Z", updatedAt: "2026-12-20T07:00:00.000Z", canUpdate: true, canDelete: true,
};

describe("formulario de una medicación", () => {
  it("RF-MAS-40 (c): cada tipo de pauta exige lo suyo", () => {
    expect(medicationProblem(draft())).toBeNull();
    expect(medicationProblem(draft({ name: " " }))).toBe("name");
    expect(medicationProblem(draft({ times: [""] }))).toBe("times");
    expect(medicationProblem(draft({ times: ["08:00", "08:00"] }))).toBe("timesRepeated");
    expect(medicationProblem(draft({ times: ["08:00", "08:04"] }))).toBe("timesClose");
    expect(medicationProblem(draft({ schedule: "EVERY_N_HOURS", firstDoseTime: "08:00" }))).toBe("intervalHours");
    expect(medicationProblem(draft({ schedule: "EVERY_N_HOURS", firstDoseTime: "08:00", intervalHours: "0" }))).toBe("intervalHours");
    expect(medicationProblem(draft({ schedule: "EVERY_N_HOURS", intervalHours: "8" }))).toBe("firstDoseTime");
    expect(medicationProblem(draft({ schedule: "EVERY_N_DAYS", firstDoseTime: "08:00", intervalDays: "1,5" }))).toBe("intervalDays");
    expect(medicationProblem(draft({ schedule: "AS_NEEDED", times: [""] }))).toBeNull();
    expect(medicationProblem(draft({ endDate: "2026-12-21" }))).toBe("endDate");
    expect(medicationProblem(draft({ endDate: "2026-12-22" }))).toBeNull();
  });

  it("RF-MAS-40 (a, b): el alta manda la pauta elegida sin restos de otra, y las horas en orden", () => {
    expect(medicationCreateInput(draft({ intervalHours: "8", firstDoseTime: "09:00", withFood: "no" }), "p1")).toEqual({
      petId: "p1", name: "Pastilla A", reason: null, dose: null, route: null, endDate: null, withFood: false, instructions: null, visitId: null,
      schedule: "DAILY_TIMES", timesOfDay: ["08:00", "20:00"], intervalHours: null, intervalDays: null, startDate: "2026-12-22", firstDoseTime: null,
    });
  });

  it("RF-MAS-41 (a, previsualización): horas fijas, desde ahora y hasta el último día incluido", () => {
    const preview = previewSchedule(draft({ endDate: "2026-12-23" }), NOW, ZONE);
    expect(preview?.times).toEqual(["08:00", "20:00"]);
    expect(iso(preview?.next)).toEqual(["2026-12-22T19:00:00.000Z", "2026-12-23T07:00:00.000Z", "2026-12-23T19:00:00.000Z"]);
  });

  it("RF-MAS-41 (b, previsualización): cada 8 horas son horas fijas; cada 10, de una en una; cada 3 días, a su hora", () => {
    expect(previewSchedule(draft({ schedule: "EVERY_N_HOURS", intervalHours: "8", firstDoseTime: "14:00" }), NOW, ZONE)?.times).toEqual(["06:00", "14:00", "22:00"]);
    const ten = previewSchedule(draft({ schedule: "EVERY_N_HOURS", intervalHours: "10", firstDoseTime: "14:00" }), NOW, ZONE);
    expect(ten?.times).toBeNull();
    expect(iso(ten?.next.slice(0, 3))).toEqual(["2026-12-22T13:00:00.000Z", "2026-12-22T23:00:00.000Z", "2026-12-23T09:00:00.000Z"]);
    expect(iso(previewSchedule(draft({ schedule: "EVERY_N_DAYS", intervalDays: "3", firstDoseTime: "09:00" }), NOW, ZONE)?.next.slice(0, 2))).toEqual(["2026-12-25T08:00:00.000Z", "2026-12-28T08:00:00.000Z"]);
  });

  it("RF-MAS-41 (c, previsualización): «si hace falta» y una pauta a medias no enseñan horas", () => {
    expect(previewSchedule(draft({ schedule: "AS_NEEDED" }), NOW, ZONE)).toBeNull();
    expect(previewSchedule(draft({ schedule: "EVERY_N_HOURS", intervalHours: "8" }), NOW, ZONE)).toBeNull();
  });

  it("RF-MAS-41 (edición): cambiar un texto no reenvía la pauta; cambiarla la manda entera", () => {
    const original = medicationToDraft(medication, ZONE);
    expect(original).toMatchObject({ intervalHours: "10", firstDoseTime: "08:00", withFood: "yes", times: [""] });
    expect(medicationUpdateInput(original, original)).toEqual({});
    const renamed = { ...original, dose: "1 comprimido" };
    expect(medicationUpdateInput(renamed, original)).toEqual({ dose: "1 comprimido" });
    expect(changesSchedule(renamed, original)).toBe(false);
    const daily = { ...original, schedule: "DAILY_TIMES" as const, times: ["09:00"] };
    expect(changesSchedule(daily, original)).toBe(true);
    expect(medicationUpdateInput(daily, original)).toEqual({ schedule: "DAILY_TIMES", timesOfDay: ["09:00"], intervalHours: null, intervalDays: null, startDate: "2026-12-20", firstDoseTime: null });
    expect(medicationUpdateInput({ ...original, endDate: "2026-12-30" }, original)).toEqual({ endDate: "2026-12-30" });
  });

  it("RF-MAS-41 (edición con una toma ya marcada hoy): avisa solo si una hora nueva de hoy aún no ha llegado", () => {
    const item = (scheduledAt: string, log: TodayItem["log"]) => ({ scheduledAt, log }) as TodayItem;
    const log = { id: "do1", loggedAt: "2026-12-22T07:05:00.000Z", loggedByMemberId: "m1", notes: null, canUndo: true };
    const marked = { today: [item("2026-12-22T07:00:00.000Z", log)] };
    const original = draft({ times: ["08:00", "20:00"] });
    // Son las 11:00 en Madrid.
    const asks = (times: string[], detail = marked) => asksAgainToday({ ...original, times }, original, detail, NOW, ZONE);
    expect(asks(["12:00", "20:00"])).toBe(true);
    expect(asks(["08:00", "20:00"])).toBe(false);
    // Ya ha pasado, o ya estaba en la pauta.
    expect(asks(["10:00", "20:00"])).toBe(false);
    expect(asks(["20:00"])).toBe(false);
    // Nada marcado hoy: ni la de ayer ni la que sigue pendiente cuentan.
    expect(asks(["12:00"], { today: [item("2026-12-21T19:00:00.000Z", log), item("2026-12-22T07:00:00.000Z", null)] })).toBe(false);
    expect(asksAgainToday({ ...original, schedule: "AS_NEEDED" }, original, marked, NOW, ZONE)).toBe(false);
  });
});
