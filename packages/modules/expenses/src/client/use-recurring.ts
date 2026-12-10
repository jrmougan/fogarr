import { useMutation, useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";
import { useInvalidateExpenses } from "./use-expenses";

/** Series de gastos recurrentes del hogar (`contract.expenses.recurring.list`, RF-GAS-51). */
export function useRecurringSeries(householdId: string) {
  const api = useExpensesApi();
  return useQuery(api.recurring.list.queryOptions({ input: { householdId } }));
}

/** Termina una serie: no se crean más gastos y los ya creados se conservan (RF-GAS-51 CA8). */
export function useEndRecurringSeries() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.recurring.end.mutationOptions({ onSuccess: invalidate }));
}
