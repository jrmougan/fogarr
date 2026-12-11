// Gastos recurrentes (docs/spec/02-gastos.md, RF-GAS-51 y anexo A.7): cuándo toca cada
// ocurrencia de una serie. Puro: «hoy» lo pasa quien llama, ya en la zona del hogar. Solo
// maneja fechas civiles: un cambio de hora no puede mover una ocurrencia de día.
import { addToPlainDate, isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";

export const EXPENSE_RECURRING_UNITS = ["WEEK", "MONTH", "YEAR"] as const;
export type ExpenseRecurringUnit = (typeof EXPENSE_RECURRING_UNITS)[number];

export const EXPENSE_RECURRING_STATUSES = ["ACTIVE", "PAUSED", "ENDED"] as const;
export type ExpenseRecurringStatus = (typeof EXPENSE_RECURRING_STATUSES)[number];

/** Por qué una serie no pudo crear su ocurrencia (queda a la espera hasta que se resuelva). */
export const EXPENSE_RECURRING_FAILURES = ["PAYER_LEFT", "PARTICIPANT_LEFT", "NO_PARTICIPANTS", "SPLIT_INVALID"] as const;
export type ExpenseRecurringFailure = (typeof EXPENSE_RECURRING_FAILURES)[number];

/** «Cada N periodos»: de 1 a 99. */
export const MAX_RECURRENCE_EVERY = 99;

/** Ocurrencias atrasadas que se crean, como mucho, por serie y ejecución (RF-GAS-51 CA4). */
export const MAX_OCCURRENCES_PER_RUN = 60;

export class RecurrenceError extends Error {
  readonly code = "INVALID_RECURRENCE";
  constructor(message: string) {
    super(message);
    this.name = "RecurrenceError";
  }
}

/** La regla de una serie: su ancla (la fecha de la primera ocurrencia) y cada cuánto se repite. */
export interface RecurrenceRule {
  unit: ExpenseRecurringUnit;
  every: number;
  /** Fecha de la primera ocurrencia: el ancla ORIGINAL, de la que se calculan todas. */
  startDate: PlainDate;
  /** Última fecha en la que puede haber ocurrencia, incluida; nulo = indefinida. */
  endDate?: PlainDate | null;
}

/** Valida la regla que llega de fuera: unidad conocida y `every` entero de 1 a 99. */
export function normalizeRecurrence(input: { unit: string; every?: number | undefined }): { unit: ExpenseRecurringUnit; every: number } {
  const unit = EXPENSE_RECURRING_UNITS.find((candidate) => candidate === input.unit);
  if (!unit) throw new RecurrenceError("La recurrencia debe ser semanal, mensual o anual");
  const every = input.every ?? 1;
  if (!Number.isInteger(every) || every < 1 || every > MAX_RECURRENCE_EVERY) throw new RecurrenceError("«Cada N periodos» debe ser un entero de 1 a 99");
  return { unit, every };
}

/** Día del mes de anclaje (1–31) de una serie mensual o anual; una semanal no tiene. */
export function anchorDayOf(unit: ExpenseRecurringUnit, startDate: PlainDate): number | null {
  if (!isPlainDate(startDate)) throw new RangeError(`Fecha civil no válida: "${startDate}"`);
  return unit === "WEEK" ? null : Number(startDate.slice(8, 10));
}

/**
 * Fecha de la ocurrencia número `index` (0 = la primera). Se calcula SIEMPRE desde el ancla
 * original, nunca desde la ocurrencia anterior: una serie del día 31 da 28/29 de febrero,
 * 31 de marzo, 30 de abril… sin deriva (anexo A.7), y una del 29 de febrero vuelve al 29
 * cada año bisiesto.
 */
export function occurrenceDate(rule: RecurrenceRule, index: number): PlainDate {
  if (!Number.isInteger(index) || index < 0) throw new RangeError("occurrenceDate: el índice debe ser un entero ≥ 0");
  const steps = index * rule.every;
  if (rule.unit === "WEEK") return addToPlainDate(rule.startDate, { weeks: steps });
  if (rule.unit === "MONTH") return addToPlainDate(rule.startDate, { months: steps });
  return addToPlainDate(rule.startDate, { years: steps });
}

function dayNumber(date: PlainDate): number {
  return Math.floor(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000);
}

/** Índice desde el que buscar: nunca por delante de la primera ocurrencia posterior a `date`. */
function indexEstimate(rule: RecurrenceRule, date: PlainDate): number {
  if (date <= rule.startDate) return 0;
  let periods: number;
  if (rule.unit === "WEEK") periods = Math.floor((dayNumber(date) - dayNumber(rule.startDate)) / 7);
  else {
    const months = (Number(date.slice(0, 4)) - Number(rule.startDate.slice(0, 4))) * 12 + (Number(date.slice(5, 7)) - Number(rule.startDate.slice(5, 7)));
    periods = rule.unit === "MONTH" ? months : Math.floor(months / 12);
  }
  // Un periodo de margen: el recorte de fin de mes puede adelantar la ocurrencia del mes.
  return Math.max(0, Math.floor(periods / rule.every) - 1);
}

/**
 * Primera ocurrencia de la serie ESTRICTAMENTE posterior a `date`, o `null` si ya no queda
 * ninguna dentro de `endDate`. No depende de que `date` sea una ocurrencia.
 */
export function nextOccurrenceAfter(rule: RecurrenceRule, date: PlainDate): PlainDate | null {
  let index = indexEstimate(rule, date);
  let candidate = occurrenceDate(rule, index);
  while (candidate <= date) {
    index += 1;
    candidate = occurrenceDate(rule, index);
  }
  return rule.endDate && candidate > rule.endDate ? null : candidate;
}

export interface DueOccurrences {
  /** Fechas programadas que toca crear, de la más antigua a la más reciente. */
  dates: PlainDate[];
  /**
   * `nextRunDate` de la serie tras crear cada una de `dates` (misma posición). `null`: no
   * queda ninguna ocurrencia dentro de `endDate` y la serie termina.
   */
  following: Array<PlainDate | null>;
}

/**
 * Ocurrencias vencidas de una serie a día de `today` (RF-GAS-51 CA1, CA4): todas las fechas
 * programadas desde `nextRunDate` hasta hoy, incluidas, con un tope por ejecución (las que
 * no caben quedan para la siguiente). Una serie que no está `ACTIVE` (pausada o terminada)
 * no vence nunca; pasada su `endDate`, tampoco.
 */
export function dueOccurrences(
  series: RecurrenceRule & { status: string; nextRunDate: PlainDate },
  today: PlainDate,
  max: number = MAX_OCCURRENCES_PER_RUN,
): DueOccurrences {
  const result: DueOccurrences = { dates: [], following: [] };
  if (series.status !== "ACTIVE") return result;
  let cursor: PlainDate | null = series.nextRunDate;
  while (cursor !== null && cursor <= today && result.dates.length < max) {
    if (series.endDate && cursor > series.endDate) break;
    const next = nextOccurrenceAfter(series, cursor);
    result.dates.push(cursor);
    result.following.push(next);
    cursor = next;
  }
  return result;
}

/** ¿Ha pasado ya la última ocurrencia posible? (`nextRunDate` posterior a `endDate`). */
export function isPastEnd(series: { endDate?: PlainDate | null; nextRunDate: PlainDate }): boolean {
  return Boolean(series.endDate) && series.nextRunDate > (series.endDate as PlainDate);
}

/**
 * Margen hacia delante de la primera fecha de una serie que sustituye a otra (RF-GAS-51 CA12):
 * como mucho un año después de la próxima fecha pendiente o de hoy, la que sea posterior.
 * PENDIENTE DE CONFIRMAR por el mantenedor (`docs/cambios/2026-12-11-gastos-terminar-y-crear-otra.md`).
 */
export const MAX_RECREATE_START_YEARS = 1;

export interface DateBounds {
  min: PlainDate;
  max: PlainDate;
}

/**
 * Primeras fechas admitidas para la serie que sustituye a otra (RF-GAS-51 CA12). Nunca antes
 * de la próxima fecha pendiente de la que termina (`nextRunDate`): las anteriores ya tienen
 * su gasto, así que empezar antes duplicaría ocurrencias. Puede ser pasada (una serie
 * atascada, CA10): el trabajo crea entonces las atrasadas (CA4).
 */
export function recreateStartBounds(nextRunDate: PlainDate, today: PlainDate): DateBounds {
  if (!isPlainDate(nextRunDate) || !isPlainDate(today)) throw new RangeError("recreateStartBounds: fechas civiles no válidas");
  const from = nextRunDate > today ? nextRunDate : today;
  return { min: nextRunDate, max: addToPlainDate(from, { years: MAX_RECREATE_START_YEARS }) };
}

/** ¿Vale `date` como fecha civil dentro de `bounds` (ambos extremos incluidos)? */
export function isWithinBounds(date: string, bounds: DateBounds): boolean {
  return isPlainDate(date) && date >= bounds.min && date <= bounds.max;
}
