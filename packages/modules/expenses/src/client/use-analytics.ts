import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";

/** Rango y miembro de la analítica; sin nada, los últimos 6 meses y la parte de quien consulta. */
export interface AnalyticsFilters {
  from?: string | undefined;
  to?: string | undefined;
  memberId?: string | undefined;
}

/** Resumen de la analítica (`contract.expenses.analytics.summary`, RF-GAS-55 y RF-GAS-56). */
export function useAnalyticsSummary(householdId: string, filters: AnalyticsFilters = {}) {
  const api = useExpensesApi();
  const input = {
    householdId,
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    ...(filters.memberId ? { memberId: filters.memberId } : {}),
  };
  return useQuery(api.analytics.summary.queryOptions({ input, placeholderData: keepPreviousData }));
}

/** Productos más comprados según los tickets (`contract.expenses.analytics.topProducts`, RF-GAS-55). */
export function useTopProducts(householdId: string, months?: number) {
  const api = useExpensesApi();
  return useQuery(api.analytics.topProducts.queryOptions({ input: { householdId, ...(months ? { months } : {}) } }));
}
