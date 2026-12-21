import type { PlainDate } from "@fogarr/core/lib/dates";
import type { OdometerScale } from "./odometer-rules";

// Consumo de lleno a lleno (docs/spec/05-vehiculos.md, apartado 3.11). Entradas: repostajes de UNA
// energía. No se guarda: se calcula al leer, así que corregir, borrar o apuntar tarde uno recalcula solo.

export interface ConsumptionRefuel {
  id: string;
  date: PlainDate;
  quantityMilli: number;
  amountCents: number | null;
  /** Lo que marcaba el cuentakilómetros. */
  odometerKm: number | null;
  isFullTank: boolean;
  missedPrevious: boolean;
}

/** Tramo VÁLIDO entre dos llenos con kilómetros. */
export interface ConsumptionSegment {
  /** El repostaje que lo cierra. */
  refuelId: string;
  openedByRefuelId: string;
  /** La del cierre: en qué periodo cuenta. */
  date: PlainDate;
  distanceKm: number;
  quantityMilli: number;
  /** `null` si a algún repostaje del tramo le falta el importe. */
  amountCents: number | null;
}

/** Orden del apartado 3.11: fecha, kilómetros (sin ellos, al final del día) e identificador. */
function chronological(refuels: readonly ConsumptionRefuel[], scale: OdometerScale) {
  return refuels
    .map((refuel) => ({ refuel, totalKm: refuel.odometerKm === null ? null : scale.toTotal(refuel.odometerKm, refuel.date) }))
    .sort((a, b) => {
      if (a.refuel.date !== b.refuel.date) return a.refuel.date < b.refuel.date ? -1 : 1;
      if (a.totalKm !== b.totalKm) return a.totalKm === null ? 1 : b.totalKm === null ? -1 : a.totalKm - b.totalKm;
      return a.refuel.id < b.refuel.id ? -1 : 1;
    });
}

export function consumptionSegments(refuels: readonly ConsumptionRefuel[], scale: OdometerScale): ConsumptionSegment[] {
  const segments: ConsumptionSegment[] = [];
  let opening: { id: string; totalKm: number } | null = null;
  let quantityMilli = 0;
  let amountCents: number | null = 0;
  let broken = false;
  for (const { refuel, totalKm } of chronological(refuels, scale)) {
    quantityMilli += refuel.quantityMilli;
    amountCents = amountCents === null || refuel.amountCents === null ? null : amountCents + refuel.amountCents;
    if (refuel.missedPrevious) broken = true;
    // Un parcial, o un lleno sin kilómetros, solo suma.
    if (!refuel.isFullTank || totalKm === null) continue;
    if (opening && !broken && totalKm > opening.totalKm) {
      segments.push({ refuelId: refuel.id, openedByRefuelId: opening.id, date: refuel.date, distanceKm: totalKm - opening.totalKm, quantityMilli, amountCents });
    }
    opening = { id: refuel.id, totalKm };
    quantityMilli = 0;
    amountCents = 0;
    broken = false;
  }
  return segments;
}

const ratio = (numerator: number, distanceKm: number) => Math.round((numerator * 100) / distanceKm);

/** Milésimas de unidad por 100 km: 6,40 L/100 km → 6400. */
export const segmentConsumption = (segment: ConsumptionSegment): number => ratio(segment.quantityMilli, segment.distanceKm);
/** Céntimos por 100 km; sin algún importe, `null`. */
export const segmentCostPer100Km = (segment: ConsumptionSegment): number | null => (segment.amountCents === null ? null : ratio(segment.amountCents, segment.distanceKm));

/** Media de varios tramos: suma de cantidades entre suma de distancias, nunca la media de medias (RF-VEH-10 d). */
export function averageConsumption(segments: readonly ConsumptionSegment[]): number | null {
  const distance = segments.reduce((sum, segment) => sum + segment.distanceKm, 0);
  return distance === 0 ? null : ratio(segments.reduce((sum, segment) => sum + segment.quantityMilli, 0), distance);
}

/** Céntimos por 100 km de energía, solo con los tramos que tienen todos sus importes. */
export function averageCostPer100Km(segments: readonly ConsumptionSegment[]): number | null {
  const exact = exactCost(segments);
  return exact === null ? null : Math.round(exact);
}

function exactCost(segments: readonly ConsumptionSegment[]): number | null {
  let distance = 0;
  let cents = 0;
  for (const segment of segments) {
    if (segment.amountCents === null) continue;
    distance += segment.distanceKm;
    cents += segment.amountCents;
  }
  return distance === 0 ? null : (cents * 100) / distance;
}

/**
 * Coste por 100 km de un vehículo con una o dos energías: la suma del de cada una, porque cada una se
 * mide sobre la distancia total (apartado 3.11, regla 8). Si a una le falta, no se da una cifra a medias.
 */
export function combinedCostPer100Km(byEnergy: ReadonlyArray<readonly ConsumptionSegment[]>): number | null {
  if (byEnergy.length === 0) return null;
  let total = 0;
  for (const segments of byEnergy) {
    const cost = exactCost(segments);
    if (cost === null) return null;
    total += cost;
  }
  return Math.round(total);
}
