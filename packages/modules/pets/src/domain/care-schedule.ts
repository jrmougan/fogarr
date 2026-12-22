import { addToPlainDate, toPlainDate, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";

// Ocurrencias de una rutina de cuidado (RF-MAS-100): qué días y a qué horas toca. A quién le toca sale de
// los turnos del núcleo (`@fogarr/core/lib/rotation`).

/** Rutinas por hogar y horas por rutina (RNF-MAS-13). */
export const MAX_CARE_TASKS = 100;
export const MAX_CARE_TIMES = 12;

export interface CareSchedule {
  /** 1 = lunes … 7 = domingo. */
  daysOfWeek: readonly number[];
  timesOfDay: readonly string[];
}

/** 1 = lunes … 7 = domingo. */
export function isoWeekday(date: PlainDate): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** Horas (`slot`) a las que toca ese día, en orden; vacío si no toca. */
export const careSlotsOn = (task: CareSchedule, date: PlainDate): string[] => (task.daysOfWeek.includes(isoWeekday(date)) ? [...task.timesOfDay].sort() : []);

/** La primera ocurrencia de una hora que no es anterior a `from`. */
export function nextCareOccurrence(task: CareSchedule, slot: string, from: Date, timeZone: string): { date: PlainDate; at: Date } | null {
  let date = toPlainDate(from, timeZone);
  for (let i = 0; i < 9; i += 1) {
    const at = zonedInstant(date, slot, timeZone);
    if (task.daysOfWeek.includes(isoWeekday(date)) && at.getTime() >= from.getTime()) return { date, at };
    date = addToPlainDate(date, { days: 1 });
  }
  return null;
}
