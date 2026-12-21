import { addToPlainDate, isPlainDate, type PlainDate } from "../lib/dates";
import { CALENDAR_SOURCES, type CalendarSource } from "./calendar-policy";

// Presentación pura de la agenda del hogar (RF-NUC-100 a RF-NUC-102), común a la web y a la
// aplicación: secciones de la vista Agenda, cuadrícula de la vista Mes y filtros de la URL.
// «Hoy» entra siempre por parámetro (el del hogar): aquí no se mira el reloj.

/** Días que abarca la vista Agenda desde hoy (además de los vencidos). */
export const CALENDAR_AGENDA_DAYS = 90;

/** Lo mínimo que hace falta de un elemento para colocarlo: su día y si está vencido. */
export interface CalendarPlaceable {
  date: PlainDate;
  overdue: boolean;
}

/**
 * Sección de la vista Agenda: «Vencido», «Hoy», «Mañana», «Esta semana» (hasta el domingo),
 * después un mes por sección (`month` = "YYYY-MM"). `earlier` recoge lo que, sin estar vencido,
 * empieza antes de hoy (un elemento de un módulo que dura varios días).
 */
export type CalendarAgendaSectionKey = "overdue" | "earlier" | "today" | "tomorrow" | "thisWeek" | "month";

export interface CalendarAgendaSection<T> {
  /** Identificador estable de la sección: la clave, o `month:YYYY-MM`. */
  id: string;
  key: CalendarAgendaSectionKey;
  /** Solo en `key = "month"`. */
  month: string | null;
  items: T[];
}

function parts(date: PlainDate): { year: number; month: number; day: number } {
  if (!isPlainDate(date)) throw new RangeError(`Fecha civil no válida: "${date}"`);
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)) };
}

/** Día de la semana ISO de una fecha civil: 1 = lunes … 7 = domingo. */
export function isoWeekday(date: PlainDate): number {
  const { year, month, day } = parts(date);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

/** Lunes de la semana de una fecha. */
export function startOfIsoWeek(date: PlainDate): PlainDate {
  return addToPlainDate(date, { days: 1 - isoWeekday(date) });
}

/** Domingo de la semana de una fecha. */
export function endOfIsoWeek(date: PlainDate): PlainDate {
  return addToPlainDate(date, { days: 7 - isoWeekday(date) });
}

/** Mes ("YYYY-MM") de una fecha civil. */
export function monthOf(date: PlainDate): string {
  parts(date);
  return date.slice(0, 7);
}

const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isCalendarMonth(value: string): boolean {
  return MONTH_PATTERN.test(value);
}

/** Primer y último día de un mes ("YYYY-MM"), ambos incluidos: el rango de la vista Mes. */
export function monthBounds(month: string): { from: PlainDate; to: PlainDate } {
  if (!isCalendarMonth(month)) throw new RangeError(`Mes no válido: "${month}"`);
  const from = `${month}-01`;
  return { from, to: addToPlainDate(addToPlainDate(from, { months: 1 }), { days: -1 }) };
}

/** Mes desplazado `delta` meses ("2026-12" + 1 → "2027-01"). */
export function shiftMonth(month: string, delta: number): string {
  return monthOf(addToPlainDate(monthBounds(month).from, { months: delta }));
}

function sectionOf(item: CalendarPlaceable, today: PlainDate, tomorrow: PlainDate, weekEnd: PlainDate): { key: CalendarAgendaSectionKey; month: string | null } {
  if (item.overdue) return { key: "overdue", month: null };
  if (item.date < today) return { key: "earlier", month: null };
  if (item.date === today) return { key: "today", month: null };
  if (item.date === tomorrow) return { key: "tomorrow", month: null };
  if (item.date <= weekEnd) return { key: "thisWeek", month: null };
  return { key: "month", month: monthOf(item.date) };
}

const FIXED_ORDER: readonly CalendarAgendaSectionKey[] = ["overdue", "earlier", "today", "tomorrow", "thisWeek"];

/**
 * Agrupa los elementos de la agenda en secciones, en este orden: «Vencido», «Antes»,
 * «Hoy», «Mañana», «Esta semana» y los meses siguientes. Dentro de cada sección se conserva el
 * orden de entrada (el servidor ya los da por fecha, hora y título). Sin secciones vacías.
 */
export function groupCalendarAgenda<T extends CalendarPlaceable>(items: readonly T[], today: PlainDate): Array<CalendarAgendaSection<T>> {
  const tomorrow = addToPlainDate(today, { days: 1 });
  const weekEnd = endOfIsoWeek(today);
  const sections = new Map<string, CalendarAgendaSection<T>>();
  for (const item of items) {
    const { key, month } = sectionOf(item, today, tomorrow, weekEnd);
    const id = month ? `month:${month}` : key;
    const section = sections.get(id) ?? { id, key, month, items: [] };
    section.items.push(item);
    sections.set(id, section);
  }
  const rank = (section: CalendarAgendaSection<T>) => {
    const fixed = FIXED_ORDER.indexOf(section.key);
    return fixed >= 0 ? String(fixed) : `9${section.month ?? ""}`;
  };
  return [...sections.values()].sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0));
}

export interface CalendarMonthDay {
  date: PlainDate;
  /** `false` en los días de relleno del mes anterior o siguiente. */
  inMonth: boolean;
}

/**
 * Cuadrícula de un mes: semanas de lunes a domingo (RF-NUC-101), desde la que contiene el día
 * 1 hasta la que contiene el último. Entre 4 y 6 semanas de 7 días.
 */
export function calendarMonthGrid(month: string): CalendarMonthDay[][] {
  const { from, to } = monthBounds(month);
  const last = endOfIsoWeek(to);
  const weeks: CalendarMonthDay[][] = [];
  for (let day = startOfIsoWeek(from); day <= last; ) {
    const week: CalendarMonthDay[] = [];
    for (let index = 0; index < 7; index += 1) {
      week.push({ date: day, inMonth: day >= from && day <= to });
      day = addToPlainDate(day, { days: 1 });
    }
    weeks.push(week);
  }
  return weeks;
}

/** Cuántos elementos tiene cada día (por `date`). */
export function countCalendarByDay(items: readonly Pick<CalendarPlaceable, "date">[]): Map<PlainDate, number> {
  const counts = new Map<PlainDate, number>();
  for (const item of items) counts.set(item.date, (counts.get(item.date) ?? 0) + 1);
  return counts;
}

/** Los elementos de un día, en el orden en que llegan. */
export function calendarItemsOn<T extends Pick<CalendarPlaceable, "date">>(items: readonly T[], day: PlainDate): T[] {
  return items.filter((item) => item.date === day);
}

// ---------------------------------------------------------------------------------------
// Filtros en la URL (RF-NUC-102): se conservan al recargar o compartir el enlace.

export const CALENDAR_VIEWS = ["agenda", "month"] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

/** Búsqueda de `/h/{id}/calendar`. Lo que no se entiende se ignora (no rompe la página). */
export interface CalendarSearch {
  /** Sin valor: agenda. */
  view?: "month";
  /** Mes de la vista Mes ("YYYY-MM"); sin valor, el de hoy. */
  month?: string;
  /** Día elegido en la vista Mes. */
  day?: PlainDate;
  /** Fuentes separadas por comas (`core,expenses`); sin valor, todas. */
  modules?: string;
  /** «Solo lo mío»: solo vale `yes`. */
  mine?: "yes";
}

/** Lee la búsqueda de la URL: valores desconocidos o mal formados se descartan. */
export function parseCalendarSearch(raw: Record<string, unknown>): CalendarSearch {
  const search: CalendarSearch = {};
  if (raw["view"] === "month") search.view = "month";
  const month = raw["month"];
  if (typeof month === "string" && isCalendarMonth(month)) search.month = month;
  const day = raw["day"];
  if (typeof day === "string" && isPlainDate(day)) search.day = day;
  const modules = calendarSourcesFromSearch(typeof raw["modules"] === "string" ? raw["modules"] : undefined);
  if (modules.length > 0) search.modules = modules.join(",");
  if (raw["mine"] === "yes") search.mine = "yes";
  return search;
}

/** Fuentes elegidas en la URL, sin repetidas ni desconocidas, en el orden de `CALENDAR_SOURCES`. */
export function calendarSourcesFromSearch(modules: string | undefined): CalendarSource[] {
  if (!modules) return [];
  const chosen = new Set(modules.split(",").map((item) => item.trim()));
  return CALENDAR_SOURCES.filter((source) => chosen.has(source));
}

/** Cambia una fuente en el filtro; si quedan todas o ninguna, sin filtro (`undefined`). */
export function toggleCalendarSource(current: readonly CalendarSource[], source: CalendarSource, available: readonly CalendarSource[]): string | undefined {
  const next = current.includes(source) ? current.filter((item) => item !== source) : [...current, source];
  const kept = available.filter((item) => next.includes(item));
  return kept.length === 0 || kept.length === available.length ? undefined : kept.join(",");
}
