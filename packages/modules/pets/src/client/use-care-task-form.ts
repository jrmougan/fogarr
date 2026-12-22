import { useState } from "react";
import { addToPlainDate, isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { assigneeFor } from "@fogarr/core/lib/rotation";
import { isoWeekday, MAX_CARE_TIMES } from "../domain/care-schedule";
import {
  PET_CARE_ASSIGNMENTS,
  PET_CARE_TASK_KINDS,
  PET_ROTATION_MODES,
  type CareTask,
  type CreateCareTaskInput,
  type PetCareAssignment,
  type PetCareTaskKind,
  type PetRotationMode,
  type UpdateCareTaskInput,
} from "../domain/types";

// Formulario de una rutina (RF-MAS-100 y RF-MAS-101) sin interfaz, común a la web y la aplicación.

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export const NOTIFY_AFTER_MIN = 5;
export const NOTIFY_AFTER_MAX = 1_440;
/** Turnos que enseña la previsualización. */
export const PREVIEW_TURNS = 5;

/** ¿Tiene sentido proponer el arenero? No a un perro, ni en una casa donde solo hay perros. */
const wantsLitter = (species: readonly string[]): boolean => species.length === 0 || species.some((key) => key !== "dog");
/** Tipos que se proponen de un toque. `species`: las de las mascotas de la rutina. */
export const suggestedCareKinds = (species: readonly string[]): PetCareTaskKind[] => PET_CARE_TASK_KINDS.filter((kind) => kind !== "OTHER" && (kind !== "LITTER" || wantsLitter(species)));
/** Todos los tipos, paseo y comida primero; lo que no se propone queda al final, disponible. */
export function orderedCareKinds(species: readonly string[]): PetCareTaskKind[] {
  const suggested = suggestedCareKinds(species);
  return [...suggested, "OTHER", ...PET_CARE_TASK_KINDS.filter((kind) => kind !== "OTHER" && !suggested.includes(kind))];
}

export interface CareTaskDraft {
  /** `null`: todas las mascotas. */
  petId: string | null;
  kind: PetCareTaskKind;
  title: string;
  daysOfWeek: number[];
  times: string[];
  assignment: PetCareAssignment;
  assigneeMemberIds: string[];
  rotationMode: PetRotationMode;
  rotationAnchor: string;
  rotationMemberIds: string[];
  /** Minutos; vacío: sin aviso. */
  notifyAfter: string;
  showInCalendar: boolean;
}

export const newCareTaskDraft = (today: PlainDate, petId: string | null): CareTaskDraft => ({
  petId,
  kind: "WALK",
  title: "",
  daysOfWeek: [...WEEK_DAYS],
  times: [""],
  assignment: "ANYONE",
  assigneeMemberIds: [],
  rotationMode: "DAY",
  rotationAnchor: today,
  rotationMemberIds: [],
  notifyAfter: "",
  showInCalendar: false,
});

export const careTaskToDraft = (task: CareTask, today: PlainDate): CareTaskDraft => ({
  petId: task.petId,
  kind: isKnownValue(PET_CARE_TASK_KINDS, task.kind) ? task.kind : "OTHER",
  title: task.title,
  daysOfWeek: [...task.daysOfWeek].sort((a, b) => a - b),
  times: [...task.timesOfDay],
  assignment: isKnownValue(PET_CARE_ASSIGNMENTS, task.assignment) ? task.assignment : "ANYONE",
  assigneeMemberIds: [...task.assigneeMemberIds],
  rotationMode: task.rotation && isKnownValue(PET_ROTATION_MODES, task.rotation.mode) ? task.rotation.mode : "DAY",
  rotationAnchor: task.rotation?.anchorDate ?? today,
  rotationMemberIds: [...(task.rotation?.memberIds ?? [])],
  notifyAfter: task.notifyAfterMinutes === null ? "" : String(task.notifyAfterMinutes),
  showInCalendar: task.showInCalendar,
});

const timesOf = (draft: CareTaskDraft): string[] => draft.times.filter((time) => time !== "").sort();

/** `undefined`: lo escrito no vale. */
function notifyAfterOf(draft: CareTaskDraft): number | null | undefined {
  const text = draft.notifyAfter.trim();
  if (text === "") return null;
  const minutes = /^\d{1,4}$/.test(text) ? Number(text) : 0;
  return minutes >= NOTIFY_AFTER_MIN && minutes <= NOTIFY_AFTER_MAX ? minutes : undefined;
}

export type CareTaskProblem = "title" | "days" | "times" | "timesRepeated" | "assignees" | "rotation" | "rotationAnchor" | "notifyAfter";

/** Lo primero que falta o no cuadra; `null` si se puede guardar. */
export function careTaskProblem(draft: CareTaskDraft): CareTaskProblem | null {
  if (draft.title.trim() === "") return "title";
  if (draft.daysOfWeek.length === 0) return "days";
  const times = timesOf(draft);
  if (times.length === 0 || times.length > MAX_CARE_TIMES || !times.every((time) => TIME.test(time))) return "times";
  if (new Set(times).size !== times.length) return "timesRepeated";
  if (draft.assignment === "FIXED" && draft.assigneeMemberIds.length === 0) return "assignees";
  if (draft.assignment === "ROTATION") {
    if (draft.rotationMemberIds.length === 0) return "rotation";
    if (!isPlainDate(draft.rotationAnchor)) return "rotationAnchor";
  }
  return notifyAfterOf(draft) === undefined ? "notifyAfter" : null;
}

/** Quién la hace. Va siempre entero: los tres datos tienen que casar. */
const assignmentFields = (draft: CareTaskDraft) => ({
  assignment: draft.assignment,
  assigneeMemberIds: draft.assignment === "FIXED" ? draft.assigneeMemberIds : [],
  rotation: draft.assignment === "ROTATION" ? { mode: draft.rotationMode, anchorDate: draft.rotationAnchor, memberIds: draft.rotationMemberIds } : null,
});

const otherFields = (draft: CareTaskDraft) => ({
  petId: draft.petId,
  kind: draft.kind,
  title: draft.title.trim(),
  daysOfWeek: [...draft.daysOfWeek].sort((a, b) => a - b),
  timesOfDay: timesOf(draft),
  notifyAfterMinutes: notifyAfterOf(draft) ?? null,
  showInCalendar: draft.showInCalendar,
});

export const careTaskCreateInput = (draft: CareTaskDraft): CreateCareTaskInput => ({ ...otherFields(draft), ...assignmentFields(draft) });

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Solo lo que cambia. */
export function careTaskUpdateInput(draft: CareTaskDraft, original: CareTaskDraft): UpdateCareTaskInput {
  const before: Record<string, unknown> = otherFields(original);
  const changed = Object.fromEntries(Object.entries(otherFields(draft)).filter(([key, value]) => !same(value, before[key])));
  return { ...changed, ...(same(assignmentFields(draft), assignmentFields(original)) ? {} : assignmentFields(draft)) };
}

/** Un turno: desde qué día y a quién le toca. */
export interface Turn {
  date: PlainDate;
  memberId: string | null;
}

/**
 * Los próximos turnos (RF-MAS-101 b): por día, uno por cada día que toca la rutina; por semana, uno por
 * semana. `[]` si no va por turnos o le falta algo.
 */
export function previewTurns(draft: Pick<CareTaskDraft, "assignment" | "daysOfWeek" | "rotationMode" | "rotationAnchor" | "rotationMemberIds">, today: PlainDate, count = PREVIEW_TURNS): Turn[] {
  if (draft.assignment !== "ROTATION" || draft.rotationMemberIds.length === 0 || draft.daysOfWeek.length === 0 || !isPlainDate(draft.rotationAnchor)) return [];
  const rotation = { mode: draft.rotationMode, memberIds: draft.rotationMemberIds, anchorDate: draft.rotationAnchor, currentMemberId: null };
  const turns: Turn[] = [];
  let week = "";
  for (let i = 0; turns.length < count; i += 1) {
    const date = addToPlainDate(today, { days: i });
    if (!draft.daysOfWeek.includes(isoWeekday(date))) continue;
    const monday = addToPlainDate(date, { days: 1 - isoWeekday(date) });
    if (draft.rotationMode === "WEEK" && monday === week) continue;
    week = monday;
    turns.push({ date, memberId: assigneeFor(rotation, date) });
  }
  return turns;
}

/** Estado del formulario. `kindLabel`: el nombre del tipo, que sirve de título hasta que se escribe otro. */
export function useCareTaskForm({ today, task, petId = null, kindLabel }: { today: PlainDate; task?: CareTask | undefined; petId?: string | null; kindLabel(kind: PetCareTaskKind): string }) {
  const [original] = useState(() => (task ? careTaskToDraft(task, today) : newCareTaskDraft(today, petId)));
  const [typed, setTyped] = useState(original);
  const [titled, setTitled] = useState(task !== undefined);
  const draft: CareTaskDraft = titled ? typed : { ...typed, title: typed.kind === "OTHER" ? "" : kindLabel(typed.kind) };
  const set = (patch: Partial<CareTaskDraft>) => {
    if (patch.title !== undefined) setTitled(true);
    setTyped((current) => ({ ...current, ...patch }));
  };
  return {
    draft,
    set,
    setTime: (index: number, time: string) => set({ times: draft.times.map((value, i) => (i === index ? time : value)) }),
    addTime: () => set({ times: [...draft.times, ""] }),
    removeTime: (index: number) => set({ times: draft.times.filter((_, i) => i !== index) }),
    canAddTime: draft.times.length < MAX_CARE_TIMES,
    problem: careTaskProblem(draft),
    turns: previewTurns(draft, today),
    /** Solo al editar. */
    changes: () => careTaskUpdateInput(draft, original),
  };
}
