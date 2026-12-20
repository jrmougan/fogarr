import { describe, expect, it } from "vitest";
import type { Reminder } from "@fogarr/core/contract";
import { REMINDER_TITLE_MAX_LENGTH } from "@fogarr/core/kernel";
import { draftLeadTimes, draftToCreateInput, draftToUpdateInput, leadTimeLabel, leadTimeOptions, newReminderDraft, reminderDraftError, reminderToDraft } from "./reminder-draft";

const MADRID = "Europe/Madrid";
const AUCKLAND = "Pacific/Auckland";

const series: Reminder = {
  id: "r1",
  ref: null,
  path: null,
  kind: "core.manual",
  title: "Revisar la caldera",
  notes: "Llamar antes",
  dueDate: "2027-02-28",
  dueAt: null,
  dueOn: "2027-02-28",
  recurrence: { unit: "MONTH", every: 1, anchor: "DUE", until: "2027-12-31" },
  leadTimes: [2880, 1440],
  status: "PENDING",
  overdue: false,
  snoozedUntil: null,
  assigneeMemberIds: ["m1", "m2"],
  createdByMemberId: "m1",
  completedAt: null,
  completedByMemberId: null,
  completedOn: null,
  canUpdate: true,
  canDelete: true,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

describe("RF-NUC-84 (web): del formulario a la API", () => {
  it("de todo el día envía `dueDate`; sin repetición ni notas, no las envía", () => {
    const draft = { ...newReminderDraft("2026-12-20"), title: "  Renovar el seguro " };
    expect(draftToCreateInput(draft, MADRID)).toEqual({ title: "Renovar el seguro", dueDate: "2026-12-20", leadTimes: [10080, 1440], assigneeMemberIds: [] });
  });

  it("con hora envía el instante de esa hora en la zona del hogar", () => {
    const draft = { ...newReminderDraft("2027-01-15"), title: "Dentista", allDay: false, time: "18:30", leadTimes: [60], unit: "WEEK" as const, every: "2", anchor: "COMPLETION" as const, notes: " con radiografía " };
    expect(draftToCreateInput(draft, MADRID)).toEqual({
      title: "Dentista",
      dueAt: "2027-01-15T17:30:00.000Z",
      recurrence: { unit: "WEEK", every: 2, anchor: "COMPLETION", until: null },
      leadTimes: [60],
      assigneeMemberIds: [],
      notes: "con radiografía",
    });
    expect(draftToCreateInput(draft, AUCKLAND)).toMatchObject({ dueAt: "2027-01-15T05:30:00.000Z" });
  });

  it("al editar, abre con la fecha y la hora del hogar y, sin cambios, no envía nada", () => {
    const timed: Reminder = { ...series, dueDate: null, dueAt: "2027-01-15T11:30:00.000Z", dueOn: "2027-01-16", leadTimes: [15] };
    const draft = reminderToDraft(timed, AUCKLAND);
    expect(draft).toMatchObject({ allDay: false, date: "2027-01-16", time: "00:30" });
    expect(draftToUpdateInput(draft, draft, AUCKLAND)).toEqual({});
  });

  it("editar el título o los avisos no reenvía la fecha ni la repetición: la serie conserva su ancla", () => {
    const original = reminderToDraft(series, MADRID);
    expect(draftToUpdateInput({ ...original, title: "Otro", notes: " ", leadTimes: [1440] }, original, MADRID)).toEqual({ title: "Otro", notes: null, leadTimes: [1440] });
    // Los mismos asignados en otro orden no son un cambio.
    expect(draftToUpdateInput({ ...original, assigneeMemberIds: ["m2", "m1"] }, original, MADRID)).toEqual({});
  });

  it("cambiar la fecha envía solo la fecha, y quitar la repetición envía `null`", () => {
    const original = reminderToDraft(series, MADRID);
    expect(draftToUpdateInput({ ...original, date: "2027-03-05" }, original, MADRID)).toEqual({ dueDate: "2027-03-05" });
    expect(draftToUpdateInput({ ...original, unit: "" }, original, MADRID)).toEqual({ recurrence: null });
    expect(draftToUpdateInput({ ...original, every: "3" }, original, MADRID)).toEqual({ recurrence: { unit: "MONTH", every: 3, anchor: "DUE", until: "2027-12-31" } });
  });

  it("pasar de con hora a todo el día cambia la clase de fecha y suelta los avisos de horas", () => {
    const original = reminderToDraft({ ...series, dueDate: null, dueAt: "2027-01-15T17:30:00.000Z", dueOn: "2027-01-15", leadTimes: [1440, 60] }, MADRID);
    expect(draftToUpdateInput({ ...original, allDay: true }, original, MADRID)).toEqual({ dueDate: "2027-01-15", leadTimes: [1440] });
  });

  it("valida título, fecha, hora, intervalo, final y número de avisos", () => {
    const valid = { ...newReminderDraft("2026-12-20"), title: "x".repeat(REMINDER_TITLE_MAX_LENGTH) };
    expect(reminderDraftError(valid)).toBeNull();
    expect(reminderDraftError({ ...valid, title: "   " })).toBe("title");
    expect(reminderDraftError({ ...valid, date: "2026-02-30" })).toBe("date");
    expect(reminderDraftError({ ...valid, allDay: false, time: "" })).toBe("time");
    // Sin hora, la hora no cuenta; sin repetición, el intervalo y el final tampoco.
    expect(reminderDraftError({ ...valid, time: "", every: "0", until: "2020-01-01" })).toBeNull();
    for (const every of ["", "0", "100", "1.5", "-1"]) expect(reminderDraftError({ ...valid, unit: "DAY", every }), every).toBe("every");
    expect(reminderDraftError({ ...valid, unit: "DAY", until: "2026-12-19" })).toBe("until");
    expect(reminderDraftError({ ...valid, unit: "DAY", until: "2026-12-20" })).toBeNull();
    expect(reminderDraftError({ ...valid, leadTimes: [1440, 2880, 4320, 5760, 7200, 8640] })).toBe("leads");
  });
});

describe("RF-NUC-81 (formulario web): antelaciones", () => {
  it("ofrece las habituales, con las de horas solo si tiene hora, y conserva las ya guardadas", () => {
    expect(leadTimeOptions(true, [])).toEqual([43200, 10080, 1440]);
    expect(leadTimeOptions(false, [])).toEqual([43200, 10080, 1440, 60, 15]);
    expect(leadTimeOptions(true, [2880, 1440, 60])).toEqual([43200, 10080, 2880, 1440]);
    expect(draftLeadTimes({ ...newReminderDraft("2026-12-20"), leadTimes: [60, 1440, 1440] })).toEqual([1440]);
  });

  it("nombra cada antelación en su unidad más grande", () => {
    expect([0, 43200, 10080, 2880, 120, 90].map((minutes) => leadTimeLabel(minutes))).toEqual([
      { key: "leadAtDue", count: 0 },
      { key: "leadMonth", count: 1 },
      { key: "leadWeeks", count: 1 },
      { key: "leadDays", count: 2 },
      { key: "leadHours", count: 2 },
      { key: "leadMinutes", count: 90 },
    ]);
  });
});
