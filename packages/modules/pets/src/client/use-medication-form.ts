import { useState } from "react";
import { addToPlainDate, isPlainDate, toPlainDate, toPlainTime, todayIn, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { PET_MEDICATION_SCHEDULES, type CreateMedicationInput, type Medication, type MedicationDetail, type PetMedicationSchedule, type UpdateMedicationInput } from "../domain/types";
import { dosesOn, fixedTimes, followingDose, hasCloseTimes, MAX_DOSE_TIMES, nextSequentialDose, type MedicationPlan } from "../domain/medication-schedule";

// Formulario de una medicación (RF-MAS-40) sin interfaz, común a la web y la aplicación. La dosis es un texto:
// aquí no se calcula ni se propone ninguna.

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MAX_INTERVAL_HOURS = 720;
export const MAX_INTERVAL_DAYS = 366;
/** Tomas que enseña la previsualización. */
export const PREVIEW_DOSES = 6;

export interface MedicationDraft {
  name: string;
  reason: string;
  dose: string;
  route: string;
  schedule: PetMedicationSchedule;
  /** Horas de una pauta diaria, en el orden en que se escriben. */
  times: string[];
  intervalHours: string;
  intervalDays: string;
  startDate: string;
  /** Hora de la primera toma de una pauta por intervalo. */
  firstDoseTime: string;
  /** Vacía: sin fecha de fin. */
  endDate: string;
  withFood: "" | "yes" | "no";
  instructions: string;
  visitId: string | null;
}

export const newMedicationDraft = (today: PlainDate, visitId: string | null = null): MedicationDraft => ({
  name: "",
  reason: "",
  dose: "",
  route: "",
  schedule: "DAILY_TIMES",
  times: [""],
  intervalHours: "",
  intervalDays: "",
  startDate: today,
  firstDoseTime: "",
  endDate: "",
  withFood: "",
  instructions: "",
  visitId,
});

export const medicationToDraft = (medication: Medication, timeZone: string): MedicationDraft => ({
  name: medication.name,
  reason: medication.reason ?? "",
  dose: medication.dose ?? "",
  route: medication.route ?? "",
  schedule: isKnownValue(PET_MEDICATION_SCHEDULES, medication.schedule) ? medication.schedule : "AS_NEEDED",
  times: medication.timesOfDay.length > 0 ? [...medication.timesOfDay] : [""],
  intervalHours: medication.intervalHours === null ? "" : String(medication.intervalHours),
  intervalDays: medication.intervalDays === null ? "" : String(medication.intervalDays),
  startDate: medication.startDate,
  firstDoseTime: medication.firstDoseAt === null ? "" : toPlainTime(new Date(medication.firstDoseAt), timeZone),
  endDate: medication.endDate ?? "",
  withFood: medication.withFood === null ? "" : medication.withFood ? "yes" : "no",
  instructions: medication.instructions ?? "",
  visitId: medication.visitId,
});

/** Entero de 1 a `max`, o `null`. */
function whole(text: string, max: number): number | null {
  const value = /^\d{1,4}$/.test(text.trim()) ? Number(text) : 0;
  return value >= 1 && value <= max ? value : null;
}

const timesOf = (draft: MedicationDraft): string[] => draft.times.filter((time) => time !== "").sort();

export type MedicationProblem = "name" | "times" | "timesRepeated" | "timesClose" | "intervalHours" | "intervalDays" | "firstDoseTime" | "startDate" | "endDate";

function scheduleProblem(draft: MedicationDraft): MedicationProblem | null {
  switch (draft.schedule) {
    case "DAILY_TIMES": {
      const times = timesOf(draft);
      if (times.length === 0 || times.length > MAX_DOSE_TIMES || !times.every((time) => TIME.test(time))) return "times";
      if (new Set(times).size !== times.length) return "timesRepeated";
      return hasCloseTimes(times) ? "timesClose" : null;
    }
    case "EVERY_N_HOURS":
      if (whole(draft.intervalHours, MAX_INTERVAL_HOURS) === null) return "intervalHours";
      return TIME.test(draft.firstDoseTime) ? null : "firstDoseTime";
    case "EVERY_N_DAYS":
      if (whole(draft.intervalDays, MAX_INTERVAL_DAYS) === null) return "intervalDays";
      return TIME.test(draft.firstDoseTime) ? null : "firstDoseTime";
    case "AS_NEEDED":
      return null;
  }
}

/** Lo primero que falta o no cuadra; `null` si se puede guardar. */
export function medicationProblem(draft: MedicationDraft): MedicationProblem | null {
  if (draft.name.trim() === "") return "name";
  const problem = scheduleProblem(draft);
  if (problem) return problem;
  if (!isPlainDate(draft.startDate)) return "startDate";
  if (draft.endDate !== "" && (!isPlainDate(draft.endDate) || draft.endDate < draft.startDate)) return "endDate";
  return null;
}

const byInterval = (schedule: PetMedicationSchedule): boolean => schedule === "EVERY_N_HOURS" || schedule === "EVERY_N_DAYS";

/** Lo que decide cuándo tocan las tomas. Va siempre entero: el servidor comprueba que casa. */
const scheduleFields = (draft: MedicationDraft) => ({
  schedule: draft.schedule,
  timesOfDay: draft.schedule === "DAILY_TIMES" ? timesOf(draft) : [],
  intervalHours: draft.schedule === "EVERY_N_HOURS" ? whole(draft.intervalHours, MAX_INTERVAL_HOURS) : null,
  intervalDays: draft.schedule === "EVERY_N_DAYS" ? whole(draft.intervalDays, MAX_INTERVAL_DAYS) : null,
  startDate: draft.startDate,
  firstDoseTime: byInterval(draft.schedule) ? draft.firstDoseTime : null,
});

const textOrNull = (text: string): string | null => text.trim() || null;

const otherFields = (draft: MedicationDraft) => ({
  name: draft.name.trim(),
  reason: textOrNull(draft.reason),
  dose: textOrNull(draft.dose),
  route: textOrNull(draft.route),
  endDate: draft.endDate || null,
  withFood: draft.withFood === "" ? null : draft.withFood === "yes",
  instructions: textOrNull(draft.instructions),
  visitId: draft.visitId,
});

export const medicationCreateInput = (draft: MedicationDraft, petId: string): CreateMedicationInput => ({ petId, ...otherFields(draft), ...scheduleFields(draft) });

/** ¿Cambia cuándo tocan las tomas (o cuándo acaban)? Es lo que hay que explicar al editar a mitad (RF-MAS-41). */
export function changesSchedule(draft: MedicationDraft, original: MedicationDraft): boolean {
  return draft.endDate !== original.endDate || JSON.stringify(scheduleFields(draft)) !== JSON.stringify(scheduleFields(original));
}

/** Solo lo que cambia: reenviar la pauta sin motivo recolocaría sus avisos. */
export function medicationUpdateInput(draft: MedicationDraft, original: MedicationDraft): UpdateMedicationInput {
  const before: Record<string, unknown> = otherFields(original);
  const changed = Object.fromEntries(Object.entries(otherFields(draft)).filter(([key, value]) => value !== before[key]));
  const schedule = JSON.stringify(scheduleFields(draft)) === JSON.stringify(scheduleFields(original)) ? {} : scheduleFields(draft);
  return { ...changed, ...schedule };
}

/** La pauta del borrador, si ya está completa. */
export function draftPlan(draft: MedicationDraft, timeZone: string): MedicationPlan | null {
  if (scheduleProblem(draft) !== null || !isPlainDate(draft.startDate) || (draft.endDate !== "" && (!isPlainDate(draft.endDate) || draft.endDate < draft.startDate))) return null;
  const { schedule, timesOfDay, intervalHours, intervalDays, startDate, firstDoseTime } = scheduleFields(draft);
  return { schedule, timesOfDay, intervalHours, intervalDays, startDate, endDate: draft.endDate || null, firstDoseAt: firstDoseTime === null ? null : zonedInstant(startDate, firstDoseTime, timeZone) };
}

/** Las próximas `count` tomas previstas desde `from` (RF-MAS-41), con el mismo cálculo que el servidor. */
export function nextDoses(plan: MedicationPlan, from: Date, timeZone: string, count: number): Date[] {
  if (plan.schedule === "AS_NEEDED") return [];
  const doses: Date[] = [];
  if (fixedTimes(plan, timeZone) === null) {
    for (let at = nextSequentialDose(plan, from, timeZone); at !== null && doses.length < count; at = followingDose(plan, at, timeZone)) doses.push(at);
    return doses;
  }
  const today = todayIn(timeZone, from);
  let day = plan.startDate > today ? plan.startDate : today;
  // Una pauta de horas fijas tiene tomas todos los días: con `count` días más el primero, a medias, sobra.
  for (let i = 0; i <= count + 1 && doses.length < count && (plan.endDate === null || day <= plan.endDate); i += 1) {
    doses.push(...dosesOn(plan, day, timeZone).filter((at) => at.getTime() >= from.getTime()));
    day = addToPlainDate(day, { days: 1 });
  }
  return doses.slice(0, count);
}

export interface SchedulePreview {
  /** Las horas de cada día, si son siempre las mismas. */
  times: string[] | null;
  next: Date[];
}

/** «Las próximas tomas»; `null` mientras la pauta no esté completa o si es «si hace falta». */
export function previewSchedule(draft: MedicationDraft, now: Date, timeZone: string): SchedulePreview | null {
  const plan = draftPlan(draft, timeZone);
  if (plan === null || plan.schedule === "AS_NEEDED") return null;
  return { times: fixedTimes(plan, timeZone), next: nextDoses(plan, now, timeZone, PREVIEW_DOSES) };
}

/**
 * ¿Pedirá hoy la pauta nueva otra toma, habiendo ya una marcada hoy? Cambiar las horas no descuenta lo ya
 * dado: la hora nueva que aún no ha llegado avisará. `medication`: su ficha, que trae las tomas de hoy.
 */
export function asksAgainToday(draft: MedicationDraft, original: MedicationDraft, medication: Pick<MedicationDetail, "today">, now: Date, timeZone: string): boolean {
  if (!changesSchedule(draft, original)) return false;
  const today = todayIn(timeZone, now);
  const isToday = (instant: string) => toPlainDate(new Date(instant), timeZone) === today;
  if (!medication.today.some((item) => item.log !== null && item.scheduledAt !== null && isToday(item.scheduledAt))) return false;
  const [plan, before] = [draftPlan(draft, timeZone), draftPlan(original, timeZone)];
  if (plan === null || plan.schedule === "AS_NEEDED") return false;
  // Una hora que ya estaba en la pauta anterior no es nueva.
  const known = new Set(before === null || before.schedule === "AS_NEEDED" ? [] : dosesOn(before, today, timeZone).map((at) => at.getTime()));
  return dosesOn(plan, today, timeZone).some((at) => at.getTime() > now.getTime() && !known.has(at.getTime()));
}

/** Estado del formulario. Con `medication`, edita. */
export function useMedicationForm({ today, timeZone, medication, visitId = null }: { today: PlainDate; timeZone: string; medication?: MedicationDetail | undefined; visitId?: string | null }) {
  const [original] = useState(() => (medication ? medicationToDraft(medication, timeZone) : newMedicationDraft(today, visitId)));
  const [draft, setDraft] = useState(original);
  const [now] = useState(() => new Date());
  const set = (patch: Partial<MedicationDraft>) => setDraft((current) => ({ ...current, ...patch }));
  return {
    draft,
    set,
    setTime: (index: number, time: string) => set({ times: draft.times.map((value, i) => (i === index ? time : value)) }),
    addTime: () => set({ times: [...draft.times, ""] }),
    removeTime: (index: number) => set({ times: draft.times.filter((_, i) => i !== index) }),
    canAddTime: draft.times.length < MAX_DOSE_TIMES,
    problem: medicationProblem(draft),
    scheduleChanged: medication !== undefined && changesSchedule(draft, original),
    asksAgainToday: medication !== undefined && asksAgainToday(draft, original, medication, now, timeZone),
    /** Solo al editar. */
    changes: () => medicationUpdateInput(draft, original),
  };
}
