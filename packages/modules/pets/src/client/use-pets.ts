import { useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";

/**
 * Mascotas del hogar (`contract.pets.pets.list`). Hook sin interfaz: lo usan igual
 * la página web y la pantalla de la aplicación.
 */
export function usePets(householdId: string) {
  const api = usePetsApi();
  return useQuery(api.pets.list.queryOptions({ input: { householdId } }));
}
