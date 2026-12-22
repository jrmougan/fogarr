import { useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";

/** Próximos cuidados: lo vencido y lo que vence en `days` días (RF-MAS-120). */
export function useUpcomingCare(householdId: string, filters: { petId?: string; days?: number } = {}, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.upcoming.list.queryOptions({ input: { householdId, ...filters }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}
