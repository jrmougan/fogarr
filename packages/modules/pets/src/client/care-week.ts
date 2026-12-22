import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { isKnownValue } from "@fogarr/core/lib/open-enum";
import { assigneeFor } from "@fogarr/core/lib/rotation";
import { careSlotsOn, isoWeekday } from "../domain/care-schedule";
import { PET_ROTATION_MODES, type CareTask } from "../domain/types";

// Reparto de una semana (RF-MAS-101): qué le toca a cada quien, día a día. Con el mismo cálculo de turnos que
// el servidor, así que vale también para semanas que aún no han llegado.

export interface CareWeekEntry {
  task: CareTask;
  /** Horas a las que toca ese día. */
  times: string[];
}
export interface CareWeekRow {
  /** `null`: de cualquiera. */
  memberId: string | null;
  /** De lunes a domingo. */
  days: Array<{ date: PlainDate; entries: CareWeekEntry[] }>;
}

export const mondayOf = (date: PlainDate): PlainDate => addToPlainDate(date, { days: 1 - isoWeekday(date) });

/** A quién le toca una rutina un día; vacío, a cualquiera. */
export function careAssigneesOn(task: CareTask, date: PlainDate): string[] {
  if (task.assignment === "FIXED") return [...task.assigneeMemberIds];
  if (task.assignment !== "ROTATION" || task.rotation === null || !isKnownValue(PET_ROTATION_MODES, task.rotation.mode)) return [];
  const { mode, anchorDate, memberIds } = task.rotation;
  const memberId = assigneeFor({ mode, anchorDate, memberIds, currentMemberId: null }, date);
  return memberId === null ? [] : [memberId];
}

/** Una fila por miembro con algo que hacer, en el orden de `memberIds`, y al final lo que puede hacer cualquiera. */
export function careWeek(tasks: readonly CareTask[], monday: PlainDate, memberIds: readonly string[]): CareWeekRow[] {
  const dates = [0, 1, 2, 3, 4, 5, 6].map((days) => addToPlainDate(monday, { days }));
  const active = tasks.filter((task) => task.isActive);
  const planned = dates.map((date) => active.flatMap((task) => {
    const times = careSlotsOn(task, date);
    return times.length === 0 ? [] : [{ entry: { task, times }, assignees: careAssigneesOn(task, date) }];
  }));
  const known = new Set(memberIds);
  // Quien ya no está en la lista de miembros sigue saliendo si algo se le asigna.
  const others = planned.flat().flatMap(({ assignees }) => assignees).filter((memberId) => !known.has(memberId));
  const rowOf = (memberId: string | null): CareWeekRow => ({
    memberId,
    days: dates.map((date, index) => ({ date, entries: (planned[index] ?? []).filter(({ assignees }) => (memberId === null ? assignees.length === 0 : assignees.includes(memberId))).map(({ entry }) => entry) })),
  });
  return [...memberIds, ...new Set(others), null].map(rowOf).filter((row) => row.days.some(({ entries }) => entries.length > 0));
}
