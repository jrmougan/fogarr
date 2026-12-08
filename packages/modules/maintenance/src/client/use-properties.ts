import { useQuery } from "@tanstack/react-query";
import { useMaintenanceApi } from "./api";

/**
 * Viviendas del hogar (`contract.maintenance.properties.list`). Hook sin interfaz: lo usan igual
 * la página web y la pantalla de la aplicación.
 */
export function useProperties(householdId: string) {
  const api = useMaintenanceApi();
  return useQuery(api.properties.list.queryOptions({ input: { householdId } }));
}
