import { useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";

/**
 * Vehículos del hogar (garaje) (`contract.vehicles.vehicles.list`). Hook sin interfaz: lo usan igual
 * la página web y la pantalla de la aplicación.
 */
export function useVehicles(householdId: string) {
  const api = useVehiclesApi();
  return useQuery(api.vehicles.list.queryOptions({ input: { householdId } }));
}
