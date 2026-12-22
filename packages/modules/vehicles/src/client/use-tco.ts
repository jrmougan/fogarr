import { useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";

/** Coste total de propiedad (RF-VEH-40); sin multas, con `includeFines: false`. */
export function useVehicleTco(householdId: string, vehicleId: string, filters: { includeFines?: boolean } = {}, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.tco.get.queryOptions({ input: { householdId, vehicleId, ...filters }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}
