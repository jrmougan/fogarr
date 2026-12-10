import { useMutation } from "@tanstack/react-query";
import { useExpensesApi } from "./api";
import { useInvalidateExpenses } from "./use-expenses";

/**
 * Importa filas ya normalizadas de un CSV bancario (`contract.expenses.imports.create`,
 * RF-GAS-53). El fichero se analiza en el cliente con `domain/bank-csv`; aquí solo viajan
 * fecha civil, céntimos y concepto. Responde `{ created, skipped }`.
 */
export function useImportExpenses() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.imports.create.mutationOptions({ onSuccess: invalidate }));
}
