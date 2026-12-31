/**
 * Fechas y zonas horarias (04-convenciones.md, apartado 8). Único punto del monorepo
 * que usa `date-fns` y `@date-fns/tz`.
 *
 * Hay dos tipos de dato y no se mezclan:
 *  - instante (`Date`, ISO 8601 UTC en JSON);
 *  - fecha civil (`PlainDate`, cadena "YYYY-MM-DD"), que NUNCA se convierte a `Date`
 *    para compararla o mostrarla.
 * La hora actual entra siempre por parámetro.
 */
import { TZDate, tzOffset } from "@date-fns/tz";

/** Fecha civil "YYYY-MM-DD". */
export type PlainDate = string;

const PLAIN_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_PATTERN = /^(\d{4})-(\d{2})$/;

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

function fromParts({ year, month, day }: DateParts): PlainDate {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseParts(value: PlainDate): DateParts {
  const match = PLAIN_DATE_PATTERN.exec(value);
  if (!match) throw new RangeError(`Fecha civil no válida: "${value}"`);
  const parts = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  // El año 0 no existe, y PostgreSQL lo rechaza.
  if (parts.year < 1 || parts.month < 1 || parts.month > 12 || parts.day < 1 || parts.day > daysInMonth(parts.year, parts.month)) {
    throw new RangeError(`Fecha civil no válida: "${value}"`);
  }
  return parts;
}

export function isPlainDate(value: string): value is PlainDate {
  try {
    parseParts(value);
    return true;
  } catch {
    return false;
  }
}

/** Instante → fecha civil en la zona indicada. */
export function toPlainDate(date: Date, timeZone: string): PlainDate {
  const zoned = new TZDate(date.getTime(), timeZone);
  return fromParts({ year: zoned.getFullYear(), month: zoned.getMonth() + 1, day: zoned.getDate() });
}

/** «Hoy» en la zona del hogar. */
export function todayIn(timeZone: string, now: Date): PlainDate {
  return toPlainDate(now, timeZone);
}

/** Fecha civil → instante de inicio de ese día en la zona. */
export function startOfDayUtc(plainDate: PlainDate, timeZone: string): Date {
  const { year, month, day } = parseParts(plainDate);
  return new Date(new TZDate(year, month - 1, day, timeZone).getTime());
}

const PLAIN_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Hora de pared "HH:MM" de un instante en la zona indicada. */
export function toPlainTime(date: Date, timeZone: string): string {
  const zoned = new TZDate(date.getTime(), timeZone);
  return `${pad(zoned.getHours())}:${pad(zoned.getMinutes())}`;
}

/**
 * Fecha civil y hora de pared "HH:MM" en la zona → instante. Una hora que no existe (la que
 * se salta al adelantar el reloj) da el instante equivalente ya adelantado; una que ocurre
 * dos veces (al atrasarlo), la primera.
 */
export function zonedInstant(plainDate: PlainDate, time: string, timeZone: string): Date {
  const { year, month, day } = parseParts(plainDate);
  const match = PLAIN_TIME_PATTERN.exec(time);
  if (!match) throw new RangeError(`Hora no válida: "${time}"`);
  // Con los desfases de antes y después de un posible cambio de hora, y no con `TZDate`: en la
  // hora repetida, su resultado depende de la zona horaria del PROCESO.
  const wall = Date.UTC(year, month - 1, day, Number(match[1]), Number(match[2]));
  const offsetAt = (instant: number) => tzOffset(timeZone, new Date(instant)) * 60_000;
  const before = offsetAt(wall - 86_400_000);
  const after = offsetAt(wall + 86_400_000);
  const valid = [wall - before, wall - after].filter((instant) => instant + offsetAt(instant) === wall);
  return new Date(valid.length > 0 ? Math.min(...valid) : wall - before);
}

/** Rango semiabierto [start, end) en UTC del mes "YYYY-MM" en la zona. */
export function monthRange(month: string, timeZone: string): { start: Date; end: Date } {
  const match = MONTH_PATTERN.exec(month);
  if (!match) throw new RangeError(`Mes no válido: "${month}"`);
  const first = `${month}-01`;
  return {
    start: startOfDayUtc(first, timeZone),
    end: startOfDayUtc(addToPlainDate(first, { months: 1 }), timeZone),
  };
}

/**
 * Suma a una fecha civil. Al sumar meses o años, el día se recorta al último del mes:
 * `addToPlainDate("2026-01-31", { months: 1 })` → "2026-02-28".
 */
export function addToPlainDate(
  plainDate: PlainDate,
  delta: { years?: number; months?: number; weeks?: number; days?: number },
): PlainDate {
  const parts = parseParts(plainDate);
  const totalMonths = parts.year * 12 + (parts.month - 1) + (delta.years ?? 0) * 12 + (delta.months ?? 0);
  const year = Math.floor(totalMonths / 12);
  const month = (totalMonths % 12) + 1;
  const day = Math.min(parts.day, daysInMonth(year, month));
  const extraDays = (delta.weeks ?? 0) * 7 + (delta.days ?? 0);
  const result = new Date(Date.UTC(year, month - 1, day + extraDays));
  return fromParts({
    year: result.getUTCFullYear(),
    month: result.getUTCMonth() + 1,
    day: result.getUTCDate(),
  });
}

/** Compara dos fechas civiles (como cadenas): negativo, 0 o positivo. */
export function comparePlainDate(a: PlainDate, b: PlainDate): number {
  parseParts(a);
  parseParts(b);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Formatea una fecha civil con `Intl`, sin pasar por la zona del dispositivo. */
export function formatPlainDate(
  plainDate: PlainDate,
  locale: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium" },
): string {
  const { year, month, day } = parseParts(plainDate);
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
}
