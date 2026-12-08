import { useQuery } from "@tanstack/react-query";
import { useListsApi } from "./api";

/**
 * Listas visibles del hogar (`contract.lists.lists.list`). Hook sin interfaz: lo usan igual
 * la página web y la pantalla de la aplicación.
 */
export function useLists(householdId: string) {
  const api = useListsApi();
  return useQuery(api.lists.list.queryOptions({ input: { householdId } }));
}
