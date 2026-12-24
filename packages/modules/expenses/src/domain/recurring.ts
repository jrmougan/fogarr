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
  /**
   * Día del mes de anclaje de una serie mensual o anual. Casi siempre es el día de `startDate`;
   * solo es mayor cuando la serie sustituye a otra desde una fecha recortada a fin de mes
   * (RF-GAS-51 CA12: la del 31 que empieza un 28 de febrero sigue siendo del 31). Ausente o
   * nulo = el día de `startDate`.
   */
  anchorDay?: number | null;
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
  const base = rule.unit === "MONTH" ? addToPlainDate(rule.startDate, { months: steps }) : addToPlainDate(rule.startDate, { years: steps });
  return withAnchorDay(base, rule.anchorDay);
}

/** Lleva `date` al día de anclaje dentro de su mes, recortado al último día del mes. */
function withAnchorDay(date: PlainDate, anchorDay: number | null | undefined): PlainDate {
  if (anchorDay === null || anchorDay === undefined) return date;
  if (!Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31) throw new RangeError("El día de anclaje debe ser un entero de 1 a 31");
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${date.slice(0, 8)}${String(Math.min(anchorDay, lastDay)).padStart(2, "0")}`;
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
 * atascada, CA10): el trabajo crea entonces las atrasadas (CA4). `proposed`, la fecha que se propone de
 * partida, siempre vale: la de una serie en pausa que se repite cada varios años puede pasar del margen.
 */
export function recreateStartBounds(nextRunDate: PlainDate, today: PlainDate, proposed: PlainDate | null = null): DateBounds {
  if (!isPlainDate(nextRunDate) || !isPlainDate(today)) throw new RangeError("recreateStartBounds: fechas civiles no válidas");
  const from = nextRunDate > today ? nextRunDate : today;
  const max = addToPlainDate(from, { years: MAX_RECREATE_START_YEARS });
  return { min: nextRunDate, max: proposed !== null && proposed > max ? proposed : max };
}

/**
 * Día de anclaje de la serie que sustituye a otra (RF-GAS-51 CA12). Si conserva la
 * periodicidad y empieza en una fecha que la antigua tenía programada, conserva su ancla:
 * una serie del 31 que se sustituye cuando su próxima fecha es el 28 de febrero sigue siendo
 * del 31 (31 de marzo, 30 de abril…), no pasa a ser del 28. Si no, el ancla es el día de la
 * primera fecha, como en cualquier serie nueva.
 */
export function replacementAnchorDay(
  old: RecurrenceRule & { anchorDay: number | null },
  unit: ExpenseRecurringUnit,
  startDate: PlainDate,
): number | null {
  if (unit === "WEEK") return null;
  if (old.unit === unit && old.anchorDay !== null) {
    const scheduled = nextOccurrenceAfter({ ...old, endDate: null }, addToPlainDate(startDate, { days: -1 }));
    if (scheduled === startDate) return old.anchorDay;
  }
  return anchorDayOf(unit, startDate);
}

/** ¿Vale `date` como fecha civil dentro de `bounds` (ambos extremos incluidos)? */
export function isWithinBounds(date: string, bounds: DateBounds): boolean {
  return isPlainDate(date) && date >= bounds.min && date <= bounds.max;
}

/**
 * Próxima fecha de una serie que se reanuda (RF-GAS-52 CA1): la primera programada de hoy en adelante. Lo que
 * tocó durante la pausa no se recupera, y una fecha posterior a hoy se conserva. Nulo si ya no queda ninguna.
 */
export function resumeDate(series: RecurrenceRule & { nextRunDate: PlainDate }, today: PlainDate): PlainDate | null {
  if (series.nextRunDate < today) return nextOccurrenceAfter(series, addToPlainDate(today, { days: -1 }));
  return isPastEnd(series) ? null : series.nextRunDate;
}

/**
 * Ancla de una serie al editarla (RF-GAS-52): con la misma regla no cambia; con otra, se cuenta desde su próxima
 * fecha, que es la misma que tenía, y conserva el día del mes, también entre meses y años: la próxima fecha
 * es siempre una de las suyas. Por semanas no hay día que conservar.
 */
export function editedAnchor(
  series: RecurrenceRule & { anchorDay: number | null; nextRunDate: PlainDate },
  rule: { unit: ExpenseRecurringUnit; every: number },
): { startDate: PlainDate; anchorDay: number | null } {
  if (series.unit === rule.unit && series.every === rule.every) return { startDate: series.startDate, anchorDay: series.anchorDay };
  return { startDate: series.nextRunDate, anchorDay: rule.unit === "WEEK" ? null : (series.anchorDay ?? anchorDayOf(rule.unit, series.nextRunDate)) };
}

/** Fechas que creará una serie en `[from, to]`, como mucho `max` (RF-GAS-52 CA2). Solo una serie activa crea algo. */
export function upcomingDates(series: RecurrenceRule & { status: string; nextRunDate: PlainDate }, from: PlainDate, to: PlainDate, max: number): PlainDate[] {
  const dates: PlainDate[] = [];
  if (series.status !== "ACTIVE") return dates;
  let cursor: PlainDate | null = series.nextRunDate >= from ? series.nextRunDate : nextOccurrenceAfter(series, addToPlainDate(from, { days: -1 }));
  while (cursor !== null && cursor <= to && !(series.endDate && cursor > series.endDate) && dates.length < max) {
    dates.push(cursor);
    cursor = nextOccurrenceAfter(series, cursor);
  }
  return dates;
}
