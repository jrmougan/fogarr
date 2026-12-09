import { useMutation, useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";
import { useInvalidateExpenses } from "./use-expenses";

/** Categorías que ve el hogar: las de sistema y, detrás, las suyas (`contract.expenses.categories.list`). */
export function useCategories(householdId: string) {
  const api = useExpensesApi();
  return useQuery(api.categories.list.queryOptions({ input: { householdId } }));
}

export function useCreateCategory() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.categories.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateCategory() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.categories.update.mutationOptions({ onSuccess: invalidate }));
}

export function useReorderCategories() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.categories.reorder.mutationOptions({ onSuccess: invalidate }));
}

export function useDuplicateCategory() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.categories.duplicate.mutationOptions({ onSuccess: invalidate }));
}

/** Borra una categoría personalizada pasando sus gastos a `reassignTo`. */
export function useRemoveCategory() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.categories.remove.mutationOptions({ onSuccess: invalidate }));
}
