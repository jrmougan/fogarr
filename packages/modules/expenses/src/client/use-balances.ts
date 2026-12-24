import { useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";

/** Cada cuánto se vuelve a leer mientras el hogar salda cuentas: las propuestas se crean un momento después (RF-GAS-42). */
export const SETTLING_POLL_MS = 4_000;

/** Saldos por miembro y plan «quién paga a quién» (`contract.expenses.balances.get`). `poll`: se refresca solo. */
export function useBalances(householdId: string, options: { poll?: boolean } = {}) {
  const api = useExpensesApi();
  return useQuery(api.balances.get.queryOptions({ input: { householdId }, refetchInterval: options.poll ? SETTLING_POLL_MS : false }));
}
