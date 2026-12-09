import { useMutation, useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";
import { useInvalidateExpenses } from "./use-expenses";

/** Etiquetas del hogar, por nombre (`contract.expenses.tags.list`). */
export function useTags(householdId: string) {
  const api = useExpensesApi();
  return useQuery(api.tags.list.queryOptions({ input: { householdId } }));
}

export function useCreateTag() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.tags.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateTag() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.tags.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveTag() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.tags.remove.mutationOptions({ onSuccess: invalidate }));
}
