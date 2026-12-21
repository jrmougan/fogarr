import { addToPlainDate, comparePlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { TaskRecurrence } from "./types";

// Fechas de las tareas (docs/spec/06-mantenimiento.md, RF-MAN-18, RF-MAN-19 y RF-MAN-21). Puro:
// «hoy» entra por parámetro, ya calculado en la zona del hogar.

/** Como mucho, «cada 99 periodos», igual que en Gastos y en los recordatorios. */
export const MAX_RECURRENCE_EVERY = 99;

const later = (a: PlainDate, b: PlainDate): PlainDate => (comparePlainDate(a, b) >= 0 ? a : b);

function addPeriods(date: PlainDate, unit: TaskRecurrence["unit"], count: number): PlainDate {
  switch (unit) {
    case "DAY":
      return addToPlainDate(date, { days: count });
    case "WEEK":
      return addToPlainDate(date, { weeks: count });
    case "MONTH":
      return addToPlainDate(date, { months: count });
    case "YEAR":
      return addToPlainDate(date, { years: count });
    default:
      throw new RangeError(`Periodicidad desconocida: ${String(unit)}`);
  }
}

const dayNumber = (date: PlainDate) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
/** Ningún periodo dura más que esto: sirve para empezar a buscar cerca. */
const LONGEST_DAYS = { DAY: 1, WEEK: 7, MONTH: 31, YEAR: 366 } as const;

export interface OccurrenceDates {
  /** Primera fecha de la serie: de ella salen todas, para que el día 31 no derive tras febrero. */
  anchorDate: PlainDate;
  /** Fecha TEÓRICA de la ocurrencia que se cierra; posponerla no la cambia. */
  seriesDate: PlainDate;
  /** Fecha prevista (la pospuesta, si se pospuso). */
  dueDate: PlainDate;
}

export interface OccurrenceClosing {
  kind: "complete" | "skip";
  /** Día en que se hizo; al saltar, hoy. */
  on: PlainDate;
}

/**
 * Fecha de la ocurrencia siguiente al cerrar una.
 *
 * - `COMPLETION`: el día en que se hizo más el intervalo. Al saltar, desde la prevista o desde hoy,
 *   la que sea posterior.
 * - `DUE`: la primera de la serie `ancla + k × intervalo` posterior a la teórica que se cierra y al
 *   día en que se hizo: una atrasada dos ciclos no deja dos seguidas y una adelantada no vuelve a
 *   salir en su fecha. Al saltar, la de hoy todavía vale.
 */
export function computeNextDueDate(recurrence: TaskRecurrence, dates: OccurrenceDates, closing: OccurrenceClosing): PlainDate {
  const { unit, every } = recurrence;
  if (!Number.isInteger(every) || every < 1) throw new RangeError("computeNextDueDate: `every` debe ser un entero >= 1");
  if (recurrence.anchor === "COMPLETION") {
    return addPeriods(closing.kind === "complete" ? closing.on : later(dates.dueDate, closing.on), unit, every);
  }
  const accept = (date: PlainDate) => date > dates.seriesDate && (closing.kind === "skip" ? date >= closing.on : date > closing.on);
  const from = later(dates.seriesDate, closing.on);
  let k = Math.max(1, Math.floor((dayNumber(from) - dayNumber(dates.anchorDate)) / (LONGEST_DAYS[unit] * every)) - 1);
  for (;;) {
    const date = addPeriods(dates.anchorDate, unit, k * every);
    if (accept(date)) return date;
    k += 1;
  }
}

/** Próximas `count` fechas a partir de `firstDate` (incluida), suponiendo que cada una se hace en su día. */
export function previewDueDates(recurrence: TaskRecurrence | null, dates: OccurrenceDates, count: number): PlainDate[] {
  const result: PlainDate[] = [];
  let current = dates;
  while (result.length < count) {
    result.push(current.dueDate);
    if (!recurrence) break;
    const next = computeNextDueDate(recurrence, current, { kind: "complete", on: current.dueDate });
    current = { anchorDate: current.anchorDate, seriesDate: next, dueDate: next };
  }
  return result;
}

/** «Vencida»: prevista antes de hoy en la zona del hogar (RF-MAN-26 a). */
export const isOverdue = (dueDate: PlainDate | null, today: PlainDate): boolean => dueDate !== null && comparePlainDate(dueDate, today) < 0;

export const TASK_BUCKETS = ["overdue", "week", "month", "later"] as const;
export type TaskBucket = (typeof TASK_BUCKETS)[number];

/** Plazo con el que se agrupan las tareas (RF-MAN-26): vencidas, próximos 7 días, próximos 30 y más adelante. */
export function taskBucket(dueDate: PlainDate | null, today: PlainDate): TaskBucket {
  if (dueDate === null) return "later";
  if (isOverdue(dueDate, today)) return "overdue";
  if (comparePlainDate(dueDate, addToPlainDate(today, { days: 7 })) <= 0) return "week";
  return comparePlainDate(dueDate, addToPlainDate(today, { days: 30 })) <= 0 ? "month" : "later";
}

/** Primera fecha propuesta para una plantilla: el día 1 de su mes sugerido, el próximo; sin mes, dentro de un periodo o hoy. */
export function suggestFirstDueDate(template: { suggestedMonth: number | null; recurrence: TaskRecurrence | null }, today: PlainDate): PlainDate {
  if (template.suggestedMonth !== null) {
    const year = Number(today.slice(0, 4));
    const month = String(template.suggestedMonth).padStart(2, "0");
    const thisYear = `${year}-${month}-01`;
    return thisYear >= today ? thisYear : `${year + 1}-${month}-01`;
  }
  return template.recurrence ? addPeriods(today, template.recurrence.unit, template.recurrence.every) : today;
}
