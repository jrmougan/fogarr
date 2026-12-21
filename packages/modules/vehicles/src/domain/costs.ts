import type { VehicleCostCategory } from "./enums";

/** Categoría del desglose de una intervención (RF-VEH-41). */
export function serviceCostCategory(kind: string): VehicleCostCategory {
  if (kind === "REPAIR" || kind === "BODYWORK") return "REPAIR";
  return kind === "TYRES" ? "TYRES" : "SERVICE";
}
