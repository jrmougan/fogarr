import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";

// Reglas del cuentakilómetros (docs/spec/05-vehiculos.md, RF-VEH-07 y RF-VEH-50).
//
// Una lectura guarda lo que MARCABA el cuentakilómetros. Al cambiarlo por otro, la cuenta vuelve a
// empezar, así que todo cálculo (distancias, vencimientos, uso) se hace con los kilómetros
// ACUMULADOS: lo que marcaba más el desfase de los cambios anteriores. Sin cambios, son lo mismo.

export interface OdometerPoint {
  id: string;
  date: PlainDate;
  /** Lo que marcaba. En un cambio, lo que marca el nuevo al ponerlo. */
  km: number;
  /** Solo en un cambio de cuentakilómetros: lo último que marcó el viejo. */
  previousFinalKm?: number | null | undefined;
}

interface OdometerChange {
  date: PlainDate;
  finalKm: number;
  newKm: number;
}

export interface OdometerScale {
  /** Kilómetros acumulados de lo que marcaba un día. */
  toTotal(km: number, date: PlainDate): number;
  /** Lo que marca el cuentakilómetros ACTUAL con esos kilómetros acumulados; `null` si quedaron en uno anterior. */
  toCurrentShown(totalKm: number): number | null;
}

const byDate = (a: { date: PlainDate }, b: { date: PlainDate }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/** El desfase de cada época, a partir de los cambios que haya entre las lecturas. */
export function odometerScale(points: readonly OdometerPoint[]): OdometerScale {
  const changes: OdometerChange[] = points
    .flatMap((point) => (point.previousFinalKm == null ? [] : [{ date: point.date, finalKm: point.previousFinalKm, newKm: point.km }]))
    .sort(byDate);
  /** ¿Lo que marcaba ese día es ya del cuentakilómetros nuevo? El mismo día del cambio, del que quede más cerca. */
  const after = (change: OdometerChange, km: number, date: PlainDate) =>
    date > change.date || (date === change.date && Math.abs(km - change.newKm) <= Math.abs(km - change.finalKm));
  return {
    toTotal: (km, date) => changes.reduce((total, change) => (after(change, km, date) ? total + change.finalKm - change.newKm : total), km),
    toCurrentShown: (totalKm) => {
      const shown = changes.reduce((km, change) => km - change.finalKm + change.newKm, totalKm);
      return shown < 0 ? null : shown;
    },
  };
}

/**
 * La primera pareja incoherente: una lectura con MENOS kilómetros que otra de un día anterior
 * (RF-VEH-07 a). Dentro del mismo día no hay orden que comprobar. `candidateId`: solo parejas en las
 * que esté; las demás ya se aceptaron.
 */
export function findOdometerConflict(points: readonly OdometerPoint[], candidateId?: string): { earlier: OdometerPoint; later: OdometerPoint } | null {
  const scale = odometerScale(points);
  // Un cambio cuenta dos veces: lo último que marcó el viejo y lo primero del nuevo suman lo mismo.
  const sorted = [...points].sort((a, b) => byDate(a, b) || (a.id < b.id ? -1 : 1)).map((point) => ({ point, total: scale.toTotal(point.km, point.date) }));
  if (candidateId === undefined) {
    let highest: (typeof sorted)[number] | null = null;
    let dayHighest: (typeof sorted)[number] | null = null;
    for (const entry of sorted) {
      if (dayHighest && entry.point.date > dayHighest.point.date) {
        if (!highest || dayHighest.total > highest.total) highest = dayHighest;
        dayHighest = null;
      }
      if (highest && entry.total < highest.total) return { earlier: highest.point, later: entry.point };
      if (!dayHighest || entry.total > dayHighest.total) dayHighest = entry;
    }
    return null;
  }
  const candidate = sorted.find((entry) => entry.point.id === candidateId);
  if (!candidate) return null;
  // De las que chocan, la más cercana en el tiempo: es la que ayuda a ver el error.
  const before = sorted.filter((entry) => entry.point.date < candidate.point.date && entry.total > candidate.total).at(-1);
  if (before) return { earlier: before.point, later: candidate.point };
  const later = sorted.find((entry) => entry.point.date > candidate.point.date && entry.total < candidate.total);
  return later ? { earlier: candidate.point, later: later.point } : null;
}

/** Kilómetros por día por encima de los cuales una lectura se avisa (RF-VEH-07 c). */
export const ODOMETER_JUMP_KM_PER_DAY = 2_000;

const dayNumber = (date: PlainDate) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
export const daysBetween = (from: PlainDate, to: PlainDate): number => dayNumber(to) - dayNumber(from);

/** ¿Un salto poco creíble desde la lectura anterior? El mismo día cuenta como uno. */
export function isOdometerJump(points: readonly OdometerPoint[], candidateId: string): boolean {
  const scale = odometerScale(points);
  const candidate = points.find((point) => point.id === candidateId);
  if (!candidate) return false;
  const total = scale.toTotal(candidate.km, candidate.date);
  let previous: { date: PlainDate; total: number } | null = null;
  for (const point of points) {
    if (point.id === candidateId || point.date > candidate.date) continue;
    const entry = { date: point.date, total: scale.toTotal(point.km, point.date) };
    if (entry.total > total) continue;
    if (!previous || entry.date > previous.date || (entry.date === previous.date && entry.total > previous.total)) previous = entry;
  }
  return previous !== null && total - previous.total > ODOMETER_JUMP_KM_PER_DAY * Math.max(1, daysBetween(previous.date, candidate.date));
}

/** La lectura vigente un día: la última hasta entonces y, ese día, la de más kilómetros acumulados; si empatan, el cambio de cuentakilómetros, que es el que queda puesto. */
export function odometerAt(points: readonly OdometerPoint[], date: PlainDate): OdometerPoint | null {
  const scale = odometerScale(points);
  let best: OdometerPoint | null = null;
  for (const point of points) {
    if (point.date > date) continue;
    if (!best || point.date > best.date) {
      best = point;
      continue;
    }
    if (point.date < best.date) continue;
    const ahead = scale.toTotal(point.km, point.date) - scale.toTotal(best.km, best.date);
    if (ahead > 0 || (ahead === 0 && best.previousFinalKm == null)) best = point;
  }
  return best;
}

/** Lo que marcaría ese día: la lectura vigente entonces o, antes de la primera, la primera. */
export function assumedKm(points: readonly OdometerPoint[], date: PlainDate): number | null {
  const known = odometerAt(points, date);
  if (known) return known.km;
  const first = points.reduce<OdometerPoint | null>((earliest, point) => (!earliest || point.date < earliest.date ? point : earliest), null);
  return first === null ? null : (first.previousFinalKm ?? first.km);
}

/** La de fecha más reciente (RF-VEH-07 d). */
export const currentOdometer = (points: readonly OdometerPoint[]): OdometerPoint | null => odometerAt(points, "9999-12-31");

/** Ventana y mínimo de días de la estimación de uso (RF-VEH-07b). */
export const USAGE_WINDOW_DAYS = 365;
export const USAGE_MIN_DAYS = 14;

/** Uso como fracción exacta, para no arrastrar redondeos: `km` en `days` días. */
export interface UsageEstimate {
  km: number;
  days: number;
  source: "READINGS" | "DECLARED";
}

/** Kilómetros diarios estimados con las lecturas del último año o, si no bastan, con lo declarado. */
export function estimateUsage(points: readonly OdometerPoint[], today: PlainDate, estimatedAnnualKm: number | null): UsageEstimate | null {
  const from = addToPlainDate(today, { days: -USAGE_WINDOW_DAYS });
  const inWindow = points.filter((point) => point.date >= from && point.date <= today);
  if (inWindow.length >= 2) {
    const scale = odometerScale(points);
    const entries = inWindow.map((point) => ({ date: point.date, total: scale.toTotal(point.km, point.date) })).sort((a, b) => byDate(a, b) || a.total - b.total);
    const first = entries[0] as (typeof entries)[number];
    const last = entries.at(-1) as (typeof entries)[number];
    const days = daysBetween(first.date, last.date);
    if (days >= USAGE_MIN_DAYS) return { km: Math.max(0, last.total - first.total), days, source: "READINGS" };
  }
  return estimatedAnnualKm === null ? null : { km: estimatedAnnualKm, days: 365, source: "DECLARED" };
}
