import { useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";

/**
 * Gastos del hogar (`contract.expenses.expenses.list`). Hook sin interfaz: lo usan igual
 * la página web y la pantalla de la aplicación.
 */
export function useExpenses(householdId: string) {
  const api = useExpensesApi();
  return useQuery(api.expenses.list.queryOptions({ input: { householdId } }));
}
