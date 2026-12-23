import { useQueryClient } from "@tanstack/react-query";
import { useCoreApi, useInvalidateCostProvider, useInvalidateCosts } from "@fogarr/core/client";
import { usePetsApi } from "./api";

/**
 * Tras una escritura caduca lo leído del módulo y lo del núcleo que sale de él: recordatorios,
 * agenda, actividad, documentos, propuestas a listas, costes y los gastos enlazados.
 */
export function useInvalidatePets(): () => Promise<void> {
  const api = usePetsApi();
  const core = useCoreApi();
  const queryClient = useQueryClient();
  const invalidateCosts = useInvalidateCosts();
  const invalidateExpenses = useInvalidateCostProvider();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: api.key() }),
      queryClient.invalidateQueries({ queryKey: core.reminders.key() }),
      queryClient.invalidateQueries({ queryKey: core.calendar.key() }),
      queryClient.invalidateQueries({ queryKey: core.activity.key() }),
      queryClient.invalidateQueries({ queryKey: core.documents.key() }),
      queryClient.invalidateQueries({ queryKey: core.listProposals.key() }),
      invalidateCosts(),
      invalidateExpenses(),
    ]);
  };
}
