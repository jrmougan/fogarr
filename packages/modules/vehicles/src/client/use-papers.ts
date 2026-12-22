import { useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";

/** Documentos del vehículo y ficheros de sus registros (RF-VEH-31). */
export function useVehiclePapers(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.papers.get.queryOptions({ input: { householdId, vehicleId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}
