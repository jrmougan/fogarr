import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { DueStatus, PetIntervalUnit } from "./enums";

// Cuándo toca una pauta preventiva (RF-MAS-30 y RF-MAS-31). Las ejecutan el servidor y los clientes, que
// enseñan «Próxima: …» antes de guardar.

export interface CarePlanInterval {
  intervalValue: number;
  intervalUnit: PetIntervalUnit;
}

/** `date` más un periodo; el día 31 se recorta al último del mes. */
export function addInterval(date: PlainDate, { intervalValue, intervalUnit }: CarePlanInterval): PlainDate {
  if (intervalUnit === "DAY") return addToPlainDate(date, { days: intervalValue });
  if (intervalUnit === "WEEK") return addToPlainDate(date, { weeks: intervalValue });
  return addToPlainDate(date, intervalUnit === "MONTH" ? { months: intervalValue } : { years: intervalValue });
}

/** Un registro que cumple la pauta: una vacuna, una desparasitación o una visita hecha. */
export interface CarePlanRecord {
  doneOn: PlainDate;
  /** «Validez hasta» o «protección hasta»: manda sobre la periodicidad. */
  validUntil: PlainDate | null;
}

export interface CarePlanFacts extends CarePlanInterval {
  /** Última vez indicada a mano, sin registro. */
  baselineDoneOn: PlainDate | null;
  /** Próxima fecha puesta a mano. El servidor la quita al llegar un registro nuevo. */
  manualDueDate: PlainDate | null;
}

export interface CarePlanDue {
  lastDoneOn: PlainDate | null;
  nextDueDate: PlainDate | null;
}

/**
 * Última vez y próxima fecha. Cuenta el registro más reciente (a igual día, el que valga más tiempo) o la
 * última vez a mano si es posterior. Sin última vez ni fecha a mano no hay próxima: la pauta no avisa.
 */
export function carePlanDue(plan: CarePlanFacts, records: readonly CarePlanRecord[]): CarePlanDue {
  const candidates = plan.baselineDoneOn === null ? [...records] : [...records, { doneOn: plan.baselineDoneOn, validUntil: null }];
  let last: CarePlanRecord | null = null;
  for (const record of candidates) {
    if (last === null || record.doneOn > last.doneOn || (record.doneOn === last.doneOn && (record.validUntil ?? "") > (last.validUntil ?? ""))) last = record;
  }
  const computed = last === null ? null : (last.validUntil ?? addInterval(last.doneOn, plan));
  return { lastDoneOn: last?.doneOn ?? null, nextDueDate: plan.manualDueDate ?? computed };
}

/** Días de «vence pronto» en la ficha y en «Próximos cuidados». */
export const DUE_SOON_DAYS = 30;

/** Vencido desde el día siguiente a su fecha. */
export function dueStatus(dueDate: PlainDate, today: PlainDate, soonDays: number = DUE_SOON_DAYS): DueStatus {
  if (dueDate < today) return "OVERDUE";
  return dueDate <= addToPlainDate(today, { days: soonDays }) ? "DUE_SOON" : "OK";
}
