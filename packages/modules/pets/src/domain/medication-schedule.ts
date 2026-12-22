import { addToPlainDate, toPlainDate, toPlainTime, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import type { PetMedicationSchedule } from "./enums";

// Cuándo tocan las tomas de una medicación (RF-MAS-41). Puro: «ahora» y la zona del hogar entran por
// parámetro. Dos formas de pauta:
//
// - HORAS FIJAS: las del día (`DAILY_TIMES`) o las que salen de «cada N horas» cuando N divide el día. Son
//   horas de pared: a las 08:00 siguen siendo las 08:00 tras un cambio de hora. Una serie por hora.
// - DE UNA EN UNA: «cada N horas» si N no divide el día (tiempo transcurrido: 10 h son 10 h) y «cada N
//   días» (a la misma hora de pared). Solo existe la próxima.

/** Horas distintas de una pauta diaria (RNF-MAS-13). */
export const MAX_DOSE_TIMES = 12;
/** Separación mínima entre dos horas de una pauta: el margen mínimo de un aviso del núcleo. */
export const MIN_DOSE_GAP_MINUTES = 5;
const DAY_MINUTES = 1_440;
/** El núcleo admite como mucho una semana de margen. */
const MAX_UNCONFIRMED_MINUTES = 7 * DAY_MINUTES;
const HOUR_MS = 3_600_000;

export interface MedicationPlan {
  schedule: PetMedicationSchedule;
  timesOfDay: readonly string[];
  intervalHours: number | null;
  intervalDays: number | null;
  startDate: PlainDate;
  /** Último día con tomas, incluido. `null`: crónico. */
  endDate: PlainDate | null;
  /** Primera toma de una pauta por intervalo. */
  firstDoseAt: Date | null;
}

const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const timeOf = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** Horas del día, ordenadas, de una pauta de horas fijas; `null` si va de una en una o es «si hace falta». */
export function fixedTimes(plan: MedicationPlan, timeZone: string): string[] | null {
  if (plan.schedule === "DAILY_TIMES") return [...plan.timesOfDay].sort();
  if (plan.schedule !== "EVERY_N_HOURS" || plan.intervalHours === null || plan.firstDoseAt === null) return null;
  const perDay = 24 / plan.intervalHours;
  if (!Number.isInteger(perDay) || perDay > MAX_DOSE_TIMES) return null;
  const first = minutesOf(toPlainTime(plan.firstDoseAt, timeZone));
  return Array.from({ length: perDay }, (_, index) => timeOf((first + index * (plan.intervalHours as number) * 60) % DAY_MINUTES)).sort();
}

/** ¿Va de una en una? Su recordatorio es el `…:next`. */
export const isSequential = (plan: MedicationPlan, timeZone: string): boolean => plan.schedule !== "AS_NEEDED" && fixedTimes(plan, timeZone) === null;

/** ¿Cae dentro del tratamiento? */
function isWithin(plan: MedicationPlan, at: Date, timeZone: string): boolean {
  const day = toPlainDate(at, timeZone);
  return day >= plan.startDate && (plan.endDate === null || day <= plan.endDate) && (plan.firstDoseAt === null || at.getTime() >= plan.firstDoseAt.getTime());
}

/** La primera toma de la serie de `time` que no es anterior a `from`; `null` si el tratamiento acaba antes. */
export function nextFixedDose(plan: MedicationPlan, time: string, from: Date, timeZone: string): Date | null {
  const earliest = plan.firstDoseAt !== null && plan.firstDoseAt.getTime() > from.getTime() ? plan.firstDoseAt : from;
  const fromDay = toPlainDate(earliest, timeZone);
  let day = fromDay > plan.startDate ? fromDay : plan.startDate;
  // Hoy, mañana o, si un cambio de hora se cruza, pasado.
  for (let i = 0; i < 3; i += 1) {
    const at = zonedInstant(day, time, timeZone);
    if (at.getTime() >= earliest.getTime()) return isWithin(plan, at, timeZone) ? at : null;
    day = addToPlainDate(day, { days: 1 });
  }
  return null;
}

/** La toma que sigue a la de `at` en una pauta de una en una; `null` si el tratamiento ha terminado. */
export function followingDose(plan: MedicationPlan, at: Date, timeZone: string): Date | null {
  let next: Date;
  if (plan.schedule === "EVERY_N_HOURS" && plan.intervalHours !== null) next = new Date(at.getTime() + plan.intervalHours * HOUR_MS);
  else if (plan.schedule === "EVERY_N_DAYS" && plan.intervalDays !== null) {
    // La hora es la de la primera toma, no la de `at`: la que un cambio de hora movió vuelve a su sitio.
    next = zonedInstant(addToPlainDate(toPlainDate(at, timeZone), { days: plan.intervalDays }), toPlainTime(plan.firstDoseAt ?? at, timeZone), timeZone);
  } else return null;
  return isWithin(plan, next, timeZone) ? next : null;
}

/** En una pauta de una en una, la primera toma de la serie (contando desde la primera) que no es anterior a `from`. */
export function nextSequentialDose(plan: MedicationPlan, from: Date, timeZone: string): Date | null {
  const first = plan.firstDoseAt;
  if (first === null) return null;
  if (first.getTime() >= from.getTime()) return isWithin(plan, first, timeZone) ? first : null;
  let at: Date;
  if (plan.schedule === "EVERY_N_HOURS" && plan.intervalHours !== null) {
    const step = plan.intervalHours * HOUR_MS;
    at = new Date(first.getTime() + Math.ceil((from.getTime() - first.getTime()) / step) * step);
  } else if (plan.schedule === "EVERY_N_DAYS" && plan.intervalDays !== null) {
    const time = toPlainTime(first, timeZone);
    const start = toPlainDate(first, timeZone);
    const elapsed = Math.floor((Date.parse(`${toPlainDate(from, timeZone)}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
    let steps = Math.floor(elapsed / plan.intervalDays);
    at = zonedInstant(addToPlainDate(start, { days: steps * plan.intervalDays }), time, timeZone);
    while (at.getTime() < from.getTime()) {
      steps += 1;
      at = zonedInstant(addToPlainDate(start, { days: steps * plan.intervalDays }), time, timeZone);
    }
  } else return null;
  return isWithin(plan, at, timeZone) ? at : null;
}

/**
 * Minutos que una toma puede seguir sin marcar antes de quedar «sin confirmar» (RF-MAS-46 a): hasta la
 * siguiente toma prevista de la MISMA medicación, sea de la serie que sea. Entre 5 minutos y una semana.
 */
export function unconfirmedAfterMinutes(plan: MedicationPlan, time: string | null, timeZone: string): number {
  const times = fixedTimes(plan, timeZone);
  let minutes = DAY_MINUTES;
  if (times === null) minutes = plan.intervalHours !== null ? plan.intervalHours * 60 : (plan.intervalDays ?? 1) * DAY_MINUTES;
  else if (time !== null && times.length > 1) {
    const own = minutesOf(time);
    const gaps = times.map((other) => (minutesOf(other) - own + DAY_MINUTES) % DAY_MINUTES).filter((gap) => gap > 0);
    minutes = Math.min(...gaps);
  }
  return Math.min(Math.max(minutes, MIN_DOSE_GAP_MINUTES), MAX_UNCONFIRMED_MINUTES);
}

/** Tomas previstas de un día civil, en orden, se hayan marcado o no. */
export function dosesOn(plan: MedicationPlan, date: PlainDate, timeZone: string): Date[] {
  const times = fixedTimes(plan, timeZone);
  if (times !== null) {
    return times
      .map((time) => zonedInstant(date, time, timeZone))
      .filter((at) => isWithin(plan, at, timeZone))
      .sort((a, b) => a.getTime() - b.getTime())
      // La hora que el cambio de verano se salta cae sobre la siguiente: es una sola toma.
      .filter((at, index, all) => at.getTime() !== all[index - 1]?.getTime());
  }
  const doses: Date[] = [];
  let at = nextSequentialDose(plan, zonedInstant(date, "00:00", timeZone), timeZone);
  while (at !== null && toPlainDate(at, timeZone) === date) {
    doses.push(at);
    at = followingDose(plan, at, timeZone);
  }
  return doses;
}

/** ¿Hay una toma prevista justo en ese instante? */
export const isPlannedDose = (plan: MedicationPlan, at: Date, timeZone: string): boolean => dosesOn(plan, toPlainDate(at, timeZone), timeZone).some((dose) => dose.getTime() === at.getTime());

/** ¿Hay dos horas demasiado juntas (también entre la última y la primera del día siguiente)? */
export function hasCloseTimes(times: readonly string[]): boolean {
  const sorted = [...times].map(minutesOf).sort((a, b) => a - b);
  return sorted.length > 1 && sorted.some((minutes, index) => (((sorted[(index + 1) % sorted.length] as number) - minutes + DAY_MINUTES) % DAY_MINUTES) < MIN_DOSE_GAP_MINUTES);
}
