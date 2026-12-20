import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CalendarListInput } from "../contract/schemas";
import { useCoreApi } from "./use-api-slice";

/** Filtros de la agenda (RF-NUC-102): rango de días, fuentes, «solo lo mío» y vencidos. */
export type CalendarFilters = CalendarListInput;

/**
 * Agenda del hogar (`contract.core.calendar.list`, revisión 32): recordatorios pendientes y
 * elementos de los módulos, ya fusionados y ordenados, más `errors` por módulo que falló
 * (RF-NUC-104). Al cambiar de mes o de filtro se conserva lo anterior mientras llega lo nuevo.
 */
export function useCalendar(householdId: string, filters: CalendarFilters, options: { enabled?: boolean } = {}) {
  const api = useCoreApi();
  return useQuery({
    ...api.calendar.list.queryOptions({ input: { householdId, ...filters } }),
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
  });
}

/** Mis feeds ICS en el hogar (RF-NUC-105). */
export function useCalendarFeeds(householdId: string) {
  const api = useCoreApi();
  return useQuery(api.calendarFeeds.list.queryOptions({ input: { householdId } }));
}

function useInvalidateFeeds() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.calendarFeeds.key() });
}

/** Crea un feed; la respuesta trae la URL, que no se vuelve a ver. */
export function useCreateCalendarFeed() {
  const api = useCoreApi();
  const onSuccess = useInvalidateFeeds();
  return useMutation(api.calendarFeeds.create.mutationOptions({ onSuccess }));
}

export function useRevokeCalendarFeed() {
  const api = useCoreApi();
  const onSuccess = useInvalidateFeeds();
  return useMutation(api.calendarFeeds.revoke.mutationOptions({ onSuccess }));
}
