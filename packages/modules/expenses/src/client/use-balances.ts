import { useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";

/** Saldos por miembro y plan «quién paga a quién» (`contract.expenses.balances.get`). */
export function useBalances(householdId: string) {
  const api = useExpensesApi();
  return useQuery(api.balances.get.queryOptions({ input: { householdId } }));
}
