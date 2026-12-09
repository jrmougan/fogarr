import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";
import { useInvalidateExpenses } from "./use-expenses";

// Hooks sin interfaz de las liquidaciones (docs/spec/02-gastos.md, apartado 5.7): los usan
// igual la página web y la pantalla de la aplicación. Toda acción cambia a la vez el
// historial, los saldos y el plan: se da por caducado todo lo leído de Gastos.

type SettlementStatusFilter = "PENDING" | "CONFIRMED" | "REJECTED" | "CANCELLED" | "VOIDED";

/** Historial de pagos, por fecha descendente y paginado por cursor (`contract.expenses.settlements.list`). */
export function useSettlements(householdId: string, options: { status?: SettlementStatusFilter[]; limit?: number } = {}) {
  const api = useExpensesApi();
  return useInfiniteQuery(
    api.settlements.list.infiniteOptions({
      input: (cursor: string | undefined) => ({
        householdId,
        ...(options.status?.length ? { status: options.status } : {}),
        ...(options.limit ? { limit: options.limit } : {}),
        ...(cursor ? { cursor } : {}),
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
  );
}

/** Pagos pendientes de confirmar del hogar (primera página; con `enabled: false` no se pide). */
export function usePendingSettlements(householdId: string, options: { enabled?: boolean } = {}) {
  const api = useExpensesApi();
  return useQuery({ ...api.settlements.list.queryOptions({ input: { householdId, status: ["PENDING"], limit: 100 } }), enabled: options.enabled ?? true });
}

/** Un pago con su estado, quién lo registró, quién lo resolvió y lo que puedo hacer con él (`can`). */
export function useSettlement(householdId: string, settlementId: string) {
  const api = useExpensesApi();
  return useQuery(api.settlements.get.queryOptions({ input: { householdId, settlementId } }));
}

/** Declarar, editar, confirmar, rechazar, cancelar y anular. Exigen conexión: ninguna se encola. */
export function useSettlementActions() {
  const api = useExpensesApi();
  const onSuccess = useInvalidateExpenses();
  return {
    create: useMutation(api.settlements.create.mutationOptions({ onSuccess })),
    update: useMutation(api.settlements.update.mutationOptions({ onSuccess })),
    confirm: useMutation(api.settlements.confirm.mutationOptions({ onSuccess })),
    reject: useMutation(api.settlements.reject.mutationOptions({ onSuccess })),
    cancel: useMutation(api.settlements.cancel.mutationOptions({ onSuccess })),
    void: useMutation(api.settlements.void.mutationOptions({ onSuccess })),
  };
}
