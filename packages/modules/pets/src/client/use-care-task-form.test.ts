import { describe, expect, it } from "vitest";
import type { CareTask } from "../domain/types";
import { careWeek, mondayOf } from "./care-week";
import { careTaskCreateInput, careTaskProblem, careTaskToDraft, careTaskUpdateInput, newCareTaskDraft, orderedCareKinds, previewTurns, suggestedCareKinds, type CareTaskDraft } from "./use-care-task-form";

// Martes.
const TODAY = "2026-12-22";
const draft = (overrides: Partial<CareTaskDraft> = {}): CareTaskDraft => ({ ...newCareTaskDraft(TODAY, "p1"), title: "Paseo", times: ["20:00", "08:00"], ...overrides });
const rotation = { assignment: "ROTATION", rotationMemberIds: ["m1", "m2"] } as const;
const task = (overrides: Partial<CareTask> = {}): CareTask => ({
  id: "t1", petId: "p1", petName: "Kira", kind: "WALK", title: "Paseo", daysOfWeek: [1, 2, 3, 4, 5, 6, 7], timesOfDay: ["08:00"], assignment: "ANYONE", assigneeMemberIds: [], rotation: null,
  notifyAfterMinutes: null, showInCalendar: false, isActive: true, createdByMemberId: "m1", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", canUpdate: true, canDelete: true, ...overrides,
});

describe("formulario de una rutina", () => {
  it("RF-MAS-100 (a): paseo y comida van primero, y a un perro no se le propone el arenero, que sigue disponible", () => {
    expect(suggestedCareKinds(["dog"])).toEqual(["WALK", "FEEDING", "GROOMING", "PLAY"]);
    expect(orderedCareKinds(["dog"])).toEqual(["WALK", "FEEDING", "GROOMING", "PLAY", "OTHER", "LITTER"]);
    expect(suggestedCareKinds(["dog", "cat"])).toContain("LITTER");
  });

  it("RF-MAS-100 (b) y RF-MAS-101: pide un día, una hora y con quién cuenta", () => {
    expect(careTaskProblem(draft())).toBeNull();
    expect(careTaskProblem(draft({ title: " " }))).toBe("title");
    expect(careTaskProblem(draft({ daysOfWeek: [] }))).toBe("days");
    expect(careTaskProblem(draft({ times: [""] }))).toBe("times");
    expect(careTaskProblem(draft({ times: ["08:00", "08:00"] }))).toBe("timesRepeated");
    expect(careTaskProblem(draft({ assignment: "FIXED" }))).toBe("assignees");
    expect(careTaskProblem(draft({ assignment: "ROTATION" }))).toBe("rotation");
    expect(careTaskProblem(draft({ ...rotation, rotationMemberIds: ["m1"], rotationAnchor: "" }))).toBe("rotationAnchor");
  });

  it("RF-MAS-104 (b, formulario): el margen del aviso es opcional, de 5 minutos a un día", () => {
    for (const notifyAfter of ["4", "1441", "media hora"]) expect(careTaskProblem(draft({ notifyAfter }))).toBe("notifyAfter");
    expect(careTaskCreateInput(draft({ notifyAfter: "30" })).notifyAfterMinutes).toBe(30);
    expect(careTaskCreateInput(draft()).notifyAfterMinutes).toBeNull();
  });

  it("RF-MAS-101 (alta): solo viaja la asignación elegida; el calendario, desactivado", () => {
    expect(careTaskCreateInput(draft({ assigneeMemberIds: ["m1"], rotationMemberIds: ["m2"] }))).toMatchObject({ assignment: "ANYONE", assigneeMemberIds: [], rotation: null, showInCalendar: false, timesOfDay: ["08:00", "20:00"] });
    expect(careTaskCreateInput(draft({ ...rotation, rotationMemberIds: ["m2", "m1"], rotationMode: "WEEK" }))).toMatchObject({ assigneeMemberIds: [], rotation: { mode: "WEEK", anchorDate: TODAY, memberIds: ["m2", "m1"] } });
  });

  it("RF-MAS-100 (c, formulario): editar manda solo lo que cambia", () => {
    const original = careTaskToDraft(task(), TODAY);
    expect(careTaskUpdateInput(original, original)).toEqual({});
    expect(careTaskUpdateInput({ ...original, times: ["08:00", "20:00"] }, original)).toEqual({ timesOfDay: ["08:00", "20:00"] });
    expect(careTaskUpdateInput({ ...original, assignment: "FIXED", assigneeMemberIds: ["m1"] }, original)).toEqual({ assignment: "FIXED", assigneeMemberIds: ["m1"], rotation: null });
  });

  it("RF-MAS-101 (b, previsualización): por día cuenta los días aunque no toque; por semana, uno cada semana", () => {
    // Martes, jueves, sábado: el turno avanza también en los días sin rutina.
    expect(previewTurns(draft({ ...rotation, rotationMemberIds: ["m1", "m2", "m3"], daysOfWeek: [2, 4, 6] }), TODAY, 3)).toEqual([
      { date: "2026-12-22", memberId: "m1" },
      { date: "2026-12-24", memberId: "m3" },
      { date: "2026-12-26", memberId: "m2" },
    ]);
    expect(previewTurns(draft({ ...rotation, rotationMemberIds: ["m1", "m2"], rotationMode: "WEEK" }), TODAY, 3)).toEqual([
      { date: "2026-12-22", memberId: "m1" },
      { date: "2026-12-28", memberId: "m2" },
      { date: "2027-01-04", memberId: "m1" },
    ]);
    expect(previewTurns(draft(), TODAY)).toEqual([]);
  });
});

describe("reparto de la semana", () => {
  it("RF-MAS-101 (b, vista semanal): cada miembro con lo suyo y, aparte, lo de cualquiera", () => {
    const monday = mondayOf(TODAY);
    expect(monday).toBe("2026-12-21");
    const walk = task({ assignment: "ROTATION", rotation: { mode: "DAY", anchorDate: monday, memberIds: ["m1", "m2"] } });
    const food = task({ id: "t2", title: "Comida", assignment: "FIXED", assigneeMemberIds: ["m1"], daysOfWeek: [1] });
    const brush = task({ id: "t3", title: "Cepillado", daysOfWeek: [7] });
    const rows = careWeek([walk, food, brush, task({ id: "t4", isActive: false })], monday, ["m1", "m2", "m3"]);
    const titles = rows.map(({ memberId, days }) => [memberId, days.map(({ entries }) => entries.map((entry) => entry.task.title).join("+"))]);
    expect(titles).toEqual([
      ["m1", ["Paseo+Comida", "", "Paseo", "", "Paseo", "", "Paseo"]],
      ["m2", ["", "Paseo", "", "Paseo", "", "Paseo", ""]],
      [null, ["", "", "", "", "", "", "Cepillado"]],
    ]);
  });
});
