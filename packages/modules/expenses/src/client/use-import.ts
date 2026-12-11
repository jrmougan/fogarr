import { useMutation } from "@tanstack/react-query";
import { useExpensesApi } from "./api";
import { useInvalidateExpenses } from "./use-expenses";

/**
 * Importa filas ya normalizadas de un CSV bancario (`contract.expenses.imports.create`,
 * RF-GAS-53). El fichero se analiza en el cliente con `domain/bank-csv`; aquí solo viajan
 * fecha civil, céntimos y concepto. Responde `{ created, skipped, reincluded }`.
 */
export function useImportExpenses() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.imports.create.mutationOptions({ onSuccess: invalidate }));
}

/**
 * Vista previa de una importación (`contract.expenses.imports.preview`, revisión 25): un estado
 * por fila (`NEW`, `IMPORTED`, `DELETED`, `INVALID`) en el orden enviado. No escribe nada; es
 * una mutación para que cada cliente decida cuándo pedirla (al cambiar el fichero o el mapeo)
 * sin meter miles de filas en la clave de una consulta.
 */
export function usePreviewImport() {
  const api = useExpensesApi();
  return useMutation(api.imports.preview.mutationOptions());
}
