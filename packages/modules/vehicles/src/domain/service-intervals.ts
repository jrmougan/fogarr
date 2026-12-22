import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { DueStatus } from "./enums";
import { daysBetween, type UsageEstimate } from "./odometer-rules";

// Vencimiento de los planes de mantenimiento (docs/spec/05-vehiculos.md, apartado 3.12): por
// kilómetros, por tiempo o por los dos, lo que ocurra antes. «Hoy» entra por parámetro y los
// kilómetros son ACUMULADOS (`odometer-rules.ts`).

export interface PlanInput {
  intervalKm: number | null;
  intervalMonths: number | null;
  lastDoneDate: PlainDate;
  /** Acumulados; `null` si no se sabe cuántos llevaba. */
  lastDoneTotalKm: number | null;
}
export interface DueContext {
  today: PlainDate;
  /** Última lectura; `null` si no hay ninguna. */
  current: { totalKm: number; date: PlainDate } | null;
  usage: UsageEstimate | null;
  dueSoonKm: number;
  dueSoonDays: number;
}
export interface PlanDue {
  nextDueTotalKm: number | null;
  nextDueDate: PlainDate | null;
  /** Cuándo se llegará a esos kilómetros, al ritmo estimado. */
  estimatedKmDueDate: PlainDate | null;
  /** La más temprana de las dos. */
  effectiveDueDate: PlainDate | null;
  /** Negativo si ya se han pasado. */
  remainingKm: number | null;
  status: DueStatus;
}

/** Diez años: más allá no se estima, porque con un uso mínimo la fecha no diría nada. */
const MAX_ESTIMATE_DAYS = 3650;

export function planDue(plan: PlanInput, context: DueContext): PlanDue {
  const { today, current, usage, dueSoonKm, dueSoonDays } = context;
  const nextDueTotalKm = plan.intervalKm === null || plan.lastDoneTotalKm === null ? null : plan.lastDoneTotalKm + plan.intervalKm;
  const nextDueDate = plan.intervalMonths === null ? null : addToPlainDate(plan.lastDoneDate, { months: plan.intervalMonths });
  const remainingKm = nextDueTotalKm === null || current === null ? null : nextDueTotalKm - current.totalKm;

  // Se cuenta desde el día de la ÚLTIMA LECTURA, no desde hoy: si no, sin lecturas nuevas la fecha
  // se alejaría cada día y el aviso no llegaría nunca.
  let estimatedKmDueDate: PlainDate | null = null;
  if (remainingKm !== null && current !== null) {
    if (remainingKm <= 0) estimatedKmDueDate = current.date;
    else if (usage !== null && usage.km > 0) {
      const days = Math.ceil((remainingKm * usage.days) / usage.km);
      if (days <= MAX_ESTIMATE_DAYS) estimatedKmDueDate = addToPlainDate(current.date, { days });
    }
  }
  const dates = [nextDueDate, estimatedKmDueDate].filter((date): date is PlainDate => date !== null).sort();
  const effectiveDueDate = dates[0] ?? null;

  const overdue = (remainingKm !== null && remainingKm <= 0) || (nextDueDate !== null && today > nextDueDate);
  const soon = (remainingKm !== null && remainingKm <= dueSoonKm) || (effectiveDueDate !== null && daysBetween(today, effectiveDueDate) <= dueSoonDays);
  return { nextDueTotalKm, nextDueDate, estimatedKmDueDate, effectiveDueDate, remainingKm, status: overdue ? "OVERDUE" : soon ? "DUE_SOON" : "OK" };
}

/** Estado de una fecha límite (ITV, póliza): vencida al día siguiente. */
export function dateDueStatus(dueDate: PlainDate, today: PlainDate, dueSoonDays: number): DueStatus {
  if (today > dueDate) return "OVERDUE";
  return daysBetween(today, dueDate) <= dueSoonDays ? "DUE_SOON" : "OK";
}

/** Días que tiene que moverse una estimación para mover el aviso (RF-VEH-36 a). */
export const ESTIMATE_TOLERANCE_DAYS = 7;

/**
 * Fecha del recordatorio de un plan (RF-VEH-36 a), a partir de la que ya tenía (`stored`).
 *
 * - `nextNoticeDay`: el primer día cuyo aviso aún no ha salido (hoy antes de las 9:00; si no, mañana).
 *   Algo ya vencido se fecha ahí: con una fecha pasada, el núcleo no avisaría nunca.
 * - Uno que ya ha llegado a su día se queda donde está: el trabajo diario no lo mueve ni repite el aviso.
 * - Una estimación solo lo mueve si cambia 7 días o más; el intervalo por tiempo es exacto y manda siempre.
 */
export function planReminderDate(due: PlanDue, stored: PlainDate | null, nextNoticeDay: PlainDate): PlainDate | null {
  const { effectiveDueDate, status } = due;
  if (effectiveDueDate === null) return null;
  const wanted = status === "OVERDUE" || effectiveDueDate < nextNoticeDay ? nextNoticeDay : effectiveDueDate;
  if (stored === null) return wanted;
  if (wanted === nextNoticeDay && stored <= nextNoticeDay) return stored;
  if (effectiveDueDate === due.nextDueDate || wanted === nextNoticeDay) return wanted;
  return Math.abs(daysBetween(stored, wanted)) >= ESTIMATE_TOLERANCE_DAYS ? wanted : stored;
}

export interface Fulfilment {
  date: PlainDate;
  odometerKm: number | null;
}
/**
 * «Última vez» de un plan: la intervención de fecha más reciente que lo cumplió o su punto de partida
 * (RF-VEH-17 b). Registrar tarde una factura antigua, o borrar una intervención, no lo descuadra: se
 * deduce siempre de lo que hay. A igual fecha gana la intervención.
 */
export function lastDoneOf(baseline: Fulfilment, fulfilments: readonly Fulfilment[]): Fulfilment & { fromRecord: boolean } {
  return fulfilments.reduce<Fulfilment & { fromRecord: boolean }>(
    (last, candidate) => (candidate.date > last.date || (candidate.date === last.date && (!last.fromRecord || (candidate.odometerKm ?? -1) > (last.odometerKm ?? -1))) ? { ...candidate, fromRecord: true } : last),
    { ...baseline, fromRecord: false },
  );
}
