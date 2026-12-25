import { addToPlainDate, comparePlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { RecurrenceUnit } from "./types";

// Cuándo toca una lista recurrente (docs/spec/03-listas.md, RF-LIS-22). Puro.

export interface RecurrenceRule {
  unit: RecurrenceUnit;
  every: number;
  anchorDate: PlainDate;
}

/** Hora del hogar a la que se ejecuta (CA2). */
export const RECURRENCE_TIME = "06:00";

const STEP = { DAY: "days", WEEK: "weeks", MONTH: "months" } as const;

/**
 * Primera fecha de la regla que no es anterior a `from`. Siempre se cuenta desde el ancla: una mensual
 * del día 31 cae el 28 de febrero y vuelve al 31 en marzo (CA1).
 */
export function firstRunFrom(rule: RecurrenceRule, from: PlainDate): PlainDate {
  const at = (step: number): PlainDate => addToPlainDate(rule.anchorDate, { [STEP[rule.unit]]: step * rule.every });
  if (comparePlainDate(rule.anchorDate, from) >= 0) return rule.anchorDate;
  // Se dobla hasta pasarse y se busca entre medias: un ancla de hace años no recorre cada día.
  let high = 1;
  while (comparePlainDate(at(high), from) < 0) high *= 2;
  let low = Math.floor(high / 2);
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (comparePlainDate(at(middle), from) < 0) low = middle;
    else high = middle;
  }
  return at(high);
}

/** La siguiente después de `day`: tras una parada larga, la primera que aún no ha llegado (CA3). */
export const nextRunAfter = (rule: RecurrenceRule, day: PlainDate): PlainDate => firstRunFrom(rule, addToPlainDate(day, { days: 1 }));

/**
 * Próxima ejecución al guardar o reanudar una regla. Lo de hoy solo cuenta si aún no son las 06:00:
 * guardar a media mañana no desmarca la lista al momento.
 */
export const nextRunWhenSaved = (rule: RecurrenceRule, today: PlainDate, time: string): PlainDate => (time < RECURRENCE_TIME ? firstRunFrom(rule, today) : nextRunAfter(rule, today));
