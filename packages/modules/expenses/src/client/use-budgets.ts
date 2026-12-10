import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";
import { useInvalidateExpenses } from "./use-expenses";

/**
 * Presupuestos de un mes con lo gastado (`contract.expenses.budgets.list`, RF-GAS-48 y 49).
 * Sin `month`, el mes en curso del hogar. Al cambiar de mes se conserva lo anterior en
 * pantalla hasta que llega lo nuevo.
 */
export function useBudgets(householdId: string, month?: string) {
  const api = useExpensesApi();
  return useQuery(api.budgets.list.queryOptions({ input: { householdId, ...(month ? { month } : {}) }, placeholderData: keepPreviousData }));
}

export function useSetBudget() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.budgets.set.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveBudget() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.budgets.remove.mutationOptions({ onSuccess: invalidate }));
}
