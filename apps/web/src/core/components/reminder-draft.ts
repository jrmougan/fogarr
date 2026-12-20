import type { Reminder, ReminderCreateInput, ReminderRotationInput, ReminderUpdateInput } from "@fogarr/core/contract";
import {
  DEFAULT_REMINDER_LEAD_TIMES,
  REMINDER_MAX_EVERY,
  REMINDER_MAX_LEAD_TIMES,
  REMINDER_MAX_OVERDUE_MINUTES,
  REMINDER_MIN_OVERDUE_MINUTES,
  REMINDER_UNITS,
  type ReminderAnchor,
  type ReminderUnit,
} from "@fogarr/core/kernel";
import { isPlainDate, toPlainTime, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { ROTATION_MODES, type RotationMode } from "@fogarr/core/lib/rotation";

// Formulario de un recordatorio manual (RF-NUC-84): del borrador a la entrada de la API. Con
// turnos y opciones de rutina (RF-NUC-168 h, RF-NUC-169 a, c, d y e).

/** Días de la semana de una repetición semanal: 1 = lunes … 7 = domingo. */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

const DAY_MINUTES = 1_440;
/** Antelaciones que se ofrecen: 1 mes, 1 semana y 1 día. */
const DAY_LEADS: readonly number[] = [43_200, 10_080, DAY_MINUTES];
/** Y, si tiene hora, 1 hora y 15 minutos. */
const TIMED_LEADS: readonly number[] = [...DAY_LEADS, 60, 15];

export interface ReminderDraft {
  title: string;
  allDay: boolean;
  date: string;
  /** "HH:MM", hora de pared del hogar. Solo cuenta si no es de todo el día. */
  time: string;
  /** Vacío: no se repite. */
  unit: ReminderUnit | "";
  every: string;
  anchor: ReminderAnchor;
  until: string;
  leadTimes: readonly number[];
  assigneeMemberIds: readonly string[];
  notes: string;
  /** Días marcados con repetición semanal; vacío, cada `every` semanas desde la fecha. */
  weekdays: readonly number[];
  /** `rotation`: por turnos. Solo cuenta si se repite. */
  assignMode: "fixed" | "rotation";
  rotationMode: RotationMode;
  /** En orden: a quién le toca primero, después… */
  rotationMemberIds: readonly string[];
  /** Fecha de partida de `DAY` y `WEEK`; vacía, el día del vencimiento. */
  rotationAnchor: string;
  /** `SKIP` solo cuenta si se repite. */
  missedPolicy: "KEEP" | "SKIP";
  showInCalendar: boolean;
  /** Minutos tras la hora para «sigue sin marcar»; vacío, sin aviso. Solo con hora. */
  overdueMinutes: string;
}

export function newReminderDraft(today: PlainDate): ReminderDraft {
  return {
    title: "",
    allDay: true,
    date: today,
    time: "09:00",
    unit: "",
    every: "1",
    anchor: "DUE",
    until: "",
    leadTimes: DEFAULT_REMINDER_LEAD_TIMES,
    assigneeMemberIds: [],
    notes: "",
    weekdays: [],
    assignMode: "fixed",
    rotationMode: "OCCURRENCE",
    rotationMemberIds: [],
    rotationAnchor: "",
    missedPolicy: "KEEP",
    showInCalendar: true,
    overdueMinutes: "",
  };
}

export function reminderToDraft(reminder: Reminder, timeZone: string): ReminderDraft {
  const { recurrence, rotation } = reminder;
  const rotationMode = ROTATION_MODES.find((mode) => mode === rotation?.mode);
  return {
    title: reminder.title,
    allDay: reminder.dueAt === null,
    date: reminder.dueOn,
    time: reminder.dueAt === null ? "09:00" : toPlainTime(new Date(reminder.dueAt), timeZone),
    unit: REMINDER_UNITS.find((unit) => unit === recurrence?.unit) ?? "",
    every: String(recurrence?.every ?? 1),
    anchor: recurrence?.anchor === "COMPLETION" ? "COMPLETION" : "DUE",
    until: recurrence?.until ?? "",
    leadTimes: reminder.leadTimes,
    assigneeMemberIds: reminder.assigneeMemberIds,
    notes: reminder.notes ?? "",
    weekdays: [...(recurrence?.weekdays ?? [])].sort((a, b) => a - b),
    // Un turno de un modo que esta web no conoce se enseña como asignado fijo: no se toca.
    assignMode: rotation && rotationMode ? "rotation" : "fixed",
    rotationMode: rotationMode ?? "OCCURRENCE",
    rotationMemberIds: rotation && rotationMode ? rotation.memberIds : [],
    rotationAnchor: rotation?.anchorDate ?? "",
    // Sin el campo (servidor anterior), como siempre: queda pendiente.
    missedPolicy: reminder.missedPolicy === "SKIP" ? "SKIP" : "KEEP",
    showInCalendar: reminder.showInCalendar ?? true,
    overdueMinutes: reminder.overdueNotifyMinutes ? String(reminder.overdueNotifyMinutes) : "",
  };
}

/** ¿Por turnos? Solo si se repite (RF-NUC-168 h). */
export const usesRotation = (draft: ReminderDraft) => draft.unit !== "" && draft.assignMode === "rotation";

/** Fecha de partida del turno: la elegida o, si no, el día del vencimiento. */
export const rotationAnchorOf = (draft: ReminderDraft) => draft.rotationAnchor || draft.date;

const fitsDue = (lead: number, allDay: boolean) => !allDay || lead % DAY_MINUTES === 0;

/** Antelaciones elegidas que valen: las de todo el día son días enteros. */
export function draftLeadTimes(draft: ReminderDraft): number[] {
  return [...new Set(draft.leadTimes)].filter((lead) => fitsDue(lead, draft.allDay)).sort((a, b) => b - a);
}

/** Casillas de «Avisos»: las habituales y las que el recordatorio ya tenía (`saved`), de más a menos antelación. */
export function leadTimeOptions(allDay: boolean, saved: readonly number[]): number[] {
  return [...new Set([...(allDay ? DAY_LEADS : TIMED_LEADS), ...saved.filter((lead) => fitsDue(lead, allDay))])].sort((a, b) => b - a);
}

/** Texto de una antelación: clave bajo `core.reminders.form` y su cantidad. */
export function leadTimeLabel(minutes: number): { key: string; count: number } {
  if (minutes === 0) return { key: "leadAtDue", count: 0 };
  if (minutes === 43_200) return { key: "leadMonth", count: 1 };
  if (minutes % (7 * DAY_MINUTES) === 0) return { key: "leadWeeks", count: minutes / (7 * DAY_MINUTES) };
  if (minutes % DAY_MINUTES === 0) return { key: "leadDays", count: minutes / DAY_MINUTES };
  if (minutes % 60 === 0) return { key: "leadHours", count: minutes / 60 };
  return { key: "leadMinutes", count: minutes };
}

export type ReminderDraftError = "title" | "date" | "time" | "every" | "until" | "leads" | "rotation" | "rotationAnchor" | "overdue";

/** El primer problema del borrador, o `null` si se puede enviar. */
export function reminderDraftError(draft: ReminderDraft): ReminderDraftError | null {
  if (draft.title.trim().length === 0) return "title";
  if (!isPlainDate(draft.date)) return "date";
  if (!draft.allDay && !/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time)) return "time";
  if (draft.unit !== "") {
    const every = Number(draft.every);
    if (!/^\d+$/.test(draft.every.trim()) || every < 1 || every > REMINDER_MAX_EVERY) return "every";
    if (draft.until !== "" && (!isPlainDate(draft.until) || draft.until < draft.date)) return "until";
  }
  if (usesRotation(draft)) {
    if (draft.rotationMemberIds.length === 0) return "rotation";
    if (draft.rotationMode !== "OCCURRENCE" && !isPlainDate(rotationAnchorOf(draft))) return "rotationAnchor";
  }
  if (!draft.allDay && draft.overdueMinutes.trim() !== "") {
    const minutes = Number(draft.overdueMinutes);
    if (!/^\d+$/.test(draft.overdueMinutes.trim()) || minutes < REMINDER_MIN_OVERDUE_MINUTES || minutes > REMINDER_MAX_OVERDUE_MINUTES) return "overdue";
  }
  return draftLeadTimes(draft).length > REMINDER_MAX_LEAD_TIMES ? "leads" : null;
}

function dueOf(draft: ReminderDraft, timeZone: string): { dueDate: string } | { dueAt: string } {
  return draft.allDay ? { dueDate: draft.date } : { dueAt: zonedInstant(draft.date, draft.time, timeZone).toISOString() };
}

function recurrenceOf(draft: ReminderDraft) {
  if (draft.unit === "") return null;
  const weekdays = draft.unit === "WEEK" ? [...new Set(draft.weekdays)].sort((a, b) => a - b) : [];
  return { unit: draft.unit, every: Number(draft.every), anchor: draft.anchor, until: draft.until || null, ...(weekdays.length > 0 ? { weekdays } : {}) };
}

function rotationOf(draft: ReminderDraft): ReminderRotationInput | null {
  if (!usesRotation(draft)) return null;
  const memberIds = [...draft.rotationMemberIds];
  return draft.rotationMode === "OCCURRENCE" ? { mode: "OCCURRENCE", memberIds } : { mode: draft.rotationMode, memberIds, anchorDate: rotationAnchorOf(draft) };
}

/** Lo que se envía de las opciones de rutina; lo que vale «como siempre» no se envía al crear. */
const missedPolicyOf = (draft: ReminderDraft) => (draft.unit !== "" && draft.missedPolicy === "SKIP" ? "SKIP" : "KEEP");
const overdueOf = (draft: ReminderDraft) => (draft.allDay || draft.overdueMinutes.trim() === "" ? null : Number(draft.overdueMinutes));

/** Entrada de `reminders.create`. El borrador ya está validado. */
export function draftToCreateInput(draft: ReminderDraft, timeZone: string): ReminderCreateInput {
  const notes = draft.notes.trim();
  const recurrence = recurrenceOf(draft);
  const rotation = rotationOf(draft);
  const overdue = overdueOf(draft);
  return {
    title: draft.title.trim(),
    ...dueOf(draft, timeZone),
    ...(recurrence ? { recurrence } : {}),
    leadTimes: draftLeadTimes(draft),
    // Con turno, el asignado lo pone el servidor: a quien le toca.
    ...(rotation ? { rotation } : { assigneeMemberIds: [...draft.assigneeMemberIds] }),
    ...(missedPolicyOf(draft) === "SKIP" ? { missedPolicy: "SKIP" as const } : {}),
    ...(draft.showInCalendar ? {} : { showInCalendar: false }),
    ...(overdue === null ? {} : { overdueNotifyMinutes: overdue }),
    ...(notes ? { notes } : {}),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Entrada de `reminders.update`: SOLO lo que ha cambiado respecto a `original`. Reenviar la
 * fecha o la repetición sin cambiarlas reiniciaría el ancla de la serie (una del día 31
 * pasaría al 28 tras editarla en febrero).
 */
export function draftToUpdateInput(draft: ReminderDraft, original: ReminderDraft, timeZone: string): ReminderUpdateInput {
  const due = (value: ReminderDraft) => [value.allDay, value.date, value.allDay ? null : value.time];
  const notes = draft.notes.trim();
  const recurrence = recurrenceOf(draft);
  const rotation = rotationOf(draft);
  const overdue = overdueOf(draft);
  // Al quitar el turno (`rotation: null`), quien tenía el turno se queda como asignado fijo, salvo
  // que se elijan otros aquí. Con turno, los asignados fijos no se envían.
  const assignees = rotation ? {} : same([...draft.assigneeMemberIds].sort(), [...original.assigneeMemberIds].sort()) ? {} : { assigneeMemberIds: [...draft.assigneeMemberIds] };
  return {
    ...(draft.title.trim() === original.title.trim() ? {} : { title: draft.title.trim() }),
    ...(same(due(draft), due(original)) ? {} : dueOf(draft, timeZone)),
    ...(same(recurrence, recurrenceOf(original)) ? {} : { recurrence }),
    ...(same(draftLeadTimes(draft), draftLeadTimes(original)) ? {} : { leadTimes: draftLeadTimes(draft) }),
    ...(same(rotation, rotationOf(original)) ? {} : { rotation }),
    ...assignees,
    ...(missedPolicyOf(draft) === missedPolicyOf(original) ? {} : { missedPolicy: missedPolicyOf(draft) }),
    ...(draft.showInCalendar === original.showInCalendar ? {} : { showInCalendar: draft.showInCalendar }),
    ...(overdue === overdueOf(original) ? {} : { overdueNotifyMinutes: overdue }),
    ...(notes === original.notes.trim() ? {} : { notes: notes || null }),
  };
}
