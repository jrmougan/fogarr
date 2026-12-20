import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { CalendarListInput } from "../contract/schemas";
import { useCoreApi } from "./use-api-slice";

/** Filtros de la agenda (RF-NUC-102): rango de días, fuentes, «solo lo mío» y vencidos. */
export type CalendarFilters = CalendarListInput;

/**
 * Agenda del hogar (`contract.core.calendar.list`, revisión 35): recordatorios pendientes y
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
