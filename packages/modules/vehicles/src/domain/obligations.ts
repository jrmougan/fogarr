import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { VehicleInspectionResult } from "./enums";

// ITV y seguro: qué registro cuenta hoy (docs/spec/05-vehiculos.md, RF-VEH-20 a RF-VEH-24). Se deduce
// del conjunto, no del último que se apuntó: registrar tarde uno antiguo no cambia lo vigente.

export interface InspectionFacts {
  id: string;
  inspectionDate: PlainDate;
  result: VehicleInspectionResult;
  createdAt: Date;
}
export const isFavorable = (result: string): boolean => result === "FAVORABLE" || result === "FAVORABLE_WITH_DEFECTS";

/** La más reciente; el mismo día, la última que se apuntó (se suspende por la mañana y se pasa por la tarde). */
export function latestInspection<T extends InspectionFacts>(inspections: readonly T[], matches: (inspection: T) => boolean = () => true): T | null {
  return inspections.reduce<T | null>(
    (latest, inspection) =>
      matches(inspection) && (!latest || inspection.inspectionDate > latest.inspectionDate || (inspection.inspectionDate === latest.inspectionDate && inspection.createdAt.getTime() >= latest.createdAt.getTime())) ? inspection : latest,
    null,
  );
}
export const latestFavorable = <T extends InspectionFacts>(inspections: readonly T[]): T | null => latestInspection(inspections, (inspection) => isFavorable(inspection.result));
/** La no favorable que sigue sin superarse, si la hay (RF-VEH-22). */
export function pendingRecheck<T extends InspectionFacts>(inspections: readonly T[]): T | null {
  const latest = latestInspection(inspections);
  return latest !== null && !isFavorable(latest.result) ? latest : null;
}

/**
 * Último día para repetir una no favorable: `months` desde la PRIMERA de la serie, así que suspender otra
 * vez dentro del plazo no lo alarga (RD 920/2017, art. 11.2 y 11.3). Agotado, la inspección es completa y
 * empieza otro (11.4). `pendingUntil`: el plazo de la que estaba sin superar.
 */
export const recheckDeadline = (on: PlainDate, months: number, pendingUntil: PlainDate | null): PlainDate => (pendingUntil !== null && pendingUntil > on ? pendingUntil : addToPlainDate(on, { months }));

export interface PolicyFacts {
  id: string;
  startDate: PlainDate;
  /** Último día de cobertura. */
  endDate: PlainDate;
}
/** ¿Se solapan dos periodos, días extremos incluidos? */
export const policiesOverlap = (a: PolicyFacts, b: PolicyFacts): boolean => a.startDate <= b.endDate && b.startDate <= a.endDate;
export const isCurrentPolicy = (policy: PolicyFacts, today: PlainDate): boolean => policy.startDate <= today && today <= policy.endDate;
/** La que termina más tarde: la única cuyo fin hay que avisar. Las demás ya tienen relevo. */
export function lastPolicy<T extends PolicyFacts>(policies: readonly T[]): T | null {
  return policies.reduce<T | null>((last, policy) => (!last || policy.endDate > last.endDate || (policy.endDate === last.endDate && policy.id > last.id) ? policy : last), null);
}
