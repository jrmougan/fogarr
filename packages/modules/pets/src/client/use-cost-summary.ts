import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";

/** Lo gastado por mascota y lo compartido (RF-MAS-114). Sin fechas, desde siempre. */
export function usePetsCostSummary(householdId: string, range: { from?: string; to?: string } = {}) {
  const api = usePetsApi();
  return useQuery(api.costs.summary.queryOptions({ input: { householdId, ...range }, placeholderData: keepPreviousData }));
}
