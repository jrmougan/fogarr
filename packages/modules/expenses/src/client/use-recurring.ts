import { useMutation, useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";
import { useInvalidateExpenses } from "./use-expenses";

/** Series de gastos recurrentes del hogar (`contract.expenses.recurring.list`, RF-GAS-51). */
export function useRecurringSeries(householdId: string, options: { enabled?: boolean } = {}) {
  const api = useExpensesApi();
  return useQuery({ ...api.recurring.list.queryOptions({ input: { householdId } }), enabled: options.enabled ?? true });
}

/** Una serie con su contenido, su regla y su próxima fecha (`contract.expenses.recurring.get`). */
export function useRecurringSeriesItem(householdId: string, seriesId: string) {
  const api = useExpensesApi();
  return useQuery(api.recurring.get.queryOptions({ input: { householdId, seriesId } }));
}

/** Termina una serie: no se crean más gastos y los ya creados se conservan (RF-GAS-51 CA8). */
export function useEndRecurringSeries() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.recurring.end.mutationOptions({ onSuccess: invalidate }));
}

/**
 * «Terminar y crear otra igual» (RF-GAS-51 CA12): termina la serie y crea la que la sustituye
 * en una sola petición (servidor revisión 26).
 */
export function useRecreateRecurringSeries() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.recurring.recreate.mutationOptions({ onSuccess: invalidate }));
}

/** Cambia una serie para lo que aún no ha creado (RF-GAS-52, servidor revisión 52). */
export function useUpdateRecurringSeries() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.recurring.update.mutationOptions({ onSuccess: invalidate }));
}

/** Pausa una serie: lo que toque mientras tanto no se crea ni se recupera (RF-GAS-52 CA1). */
export function usePauseRecurringSeries() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.recurring.pause.mutationOptions({ onSuccess: invalidate }));
}

/** Reanuda una serie pausada desde su primera fecha de hoy en adelante. */
export function useResumeRecurringSeries() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.recurring.resume.mutationOptions({ onSuccess: invalidate }));
}
