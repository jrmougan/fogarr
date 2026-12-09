import { useMutation, useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";
import { useInvalidateExpenses } from "./use-expenses";

/** Ajustes de Gastos en el hogar (`contract.expenses.settings.get`). */
export function useExpensesSettings(householdId: string) {
  const api = useExpensesApi();
  return useQuery(api.settings.get.queryOptions({ input: { householdId } }));
}

export function useSetExpensesSettings() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.settings.set.mutationOptions({ onSuccess: invalidate }));
}

/** Perfil de reparto de cada miembro activo, en orden canónico (`contract.expenses.memberProfiles.list`). */
export function useMemberProfiles(householdId: string) {
  const api = useExpensesApi();
  return useQuery(api.memberProfiles.list.queryOptions({ input: { householdId } }));
}

export function useSetMemberProfile() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.memberProfiles.set.mutationOptions({ onSuccess: invalidate }));
}
