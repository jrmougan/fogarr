import { useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";

/** Costes de un vehículo por categoría y por mes; sin periodo, los últimos doce meses (RF-VEH-41). */
export function useVehicleCosts(householdId: string, vehicleId: string, range: { from?: string; to?: string; all?: boolean } = {}, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.costs.get.queryOptions({ input: { householdId, vehicleId, ...range }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}
