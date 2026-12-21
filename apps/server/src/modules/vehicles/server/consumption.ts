import {
  averageConsumption,
  consumptionSegments,
  segmentConsumption,
  segmentCostPer100Km,
  type ConsumptionRefuel,
  type ConsumptionSegment,
} from "@fogarr/module-vehicles/domain/consumption";
import { odometerScale } from "@fogarr/module-vehicles/domain/odometer-rules";
import type { ConsumptionSegmentView, VehicleEnergyKind } from "@fogarr/module-vehicles/domain/types";
import type { TenantDb } from "@/core/db";
import { odometerPoints } from "./odometer-store";

// El consumo se calcula al leer y SIEMPRE con todos los repostajes de cada energía: una página o un
// periodo solo eligen qué tramos se enseñan, no de qué salen (apartado 3.11).

export interface EnergyLog {
  energyKind: VehicleEnergyKind;
  refuels: ConsumptionRefuel[];
  /** Del más antiguo al más reciente. */
  segments: ConsumptionSegment[];
}

/** Un registro por energía usada, con una lectura por tabla. */
export async function loadEnergyLogs(db: TenantDb, vehicleId: string): Promise<EnergyLog[]> {
  const [rows, points] = await Promise.all([
    db
      .selectFrom("vehicles_refuel")
      .select(["id", "refuelDate as date", "energyKind", "quantityMilli", "amountCents", "odometerKm", "isFullTank", "missedPrevious"])
      .where("vehicleId", "=", vehicleId)
      .orderBy("refuelDate")
      .orderBy("id")
      .execute(),
    odometerPoints(db, vehicleId),
  ]);
  const scale = odometerScale(points);
  const byEnergy = new Map<VehicleEnergyKind, ConsumptionRefuel[]>();
  for (const { energyKind, ...refuel } of rows) {
    const group = byEnergy.get(energyKind);
    if (group) group.push(refuel);
    else byEnergy.set(energyKind, [refuel]);
  }
  return [...byEnergy].map(([energyKind, refuels]) => ({ energyKind, refuels, segments: consumptionSegments(refuels, scale) }));
}

export const segmentView = (segment: ConsumptionSegment): ConsumptionSegmentView => ({
  distanceKm: segment.distanceKm,
  quantityMilli: segment.quantityMilli,
  consumptionMilliPer100Km: segmentConsumption(segment),
  costCentsPer100Km: segmentCostPer100Km(segment),
});

/** Consumo medio de cada energía desde un día, para la ficha. */
export function averagesSince(logs: readonly EnergyLog[], from: string): Array<{ energyKind: VehicleEnergyKind; averageMilliPer100Km: number }> {
  return logs.flatMap(({ energyKind, segments }) => {
    const averageMilliPer100Km = averageConsumption(segments.filter((segment) => segment.date >= from));
    return averageMilliPer100Km === null ? [] : [{ energyKind, averageMilliPer100Km }];
  });
}
