import { useQuery } from "@tanstack/react-query";
import type { VehicleFuelType, VehicleType } from "../domain/types";
import { useVehiclesApi } from "./api";

/** Mantenimientos habituales de un tipo de vehículo, con intervalos orientativos (RF-VEH-15). */
export function useServiceTemplates(householdId: string, input: { type: VehicleType; fuelType?: VehicleFuelType; tracksOdometer?: boolean }, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.serviceTemplates.list.queryOptions({ input: { householdId, ...input }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}
