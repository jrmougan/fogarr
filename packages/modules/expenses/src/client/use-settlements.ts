import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useExpensesApi } from "./api";
import { proposedTotals } from "../domain/balance-summary";
import type { PendingTotals } from "../domain/settlements";
import type { Balances } from "../domain/types";
import { SETTLING_POLL_MS } from "./use-balances";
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

/** Pagos pendientes de confirmar del hogar (primera página; con `enabled: false` no se pide; con `poll` se refresca sola). */
export function usePendingSettlements(householdId: string, options: { enabled?: boolean; poll?: boolean } = {}) {
  const api = useExpensesApi();
  return useQuery({ ...api.settlements.list.queryOptions({ input: { householdId, status: ["PENDING"], limit: 100 } }), enabled: options.enabled ?? true, refetchInterval: options.poll ? SETTLING_POLL_MS : false });
}

/**
 * Lo que hay propuesto por fogarr al saldar cuentas, por miembro (RF-GAS-42), para no decir junto a un
 * saldo que alguien ha pagado. Solo lee los pagos si los saldos traen algo pendiente; si no llegan, `undefined`.
 */
export function useProposedTotals(householdId: string, balances: Pick<Balances, "members"> | undefined, options: { enabled?: boolean } = {}): ReadonlyMap<string, PendingTotals> | undefined {
  const some = balances?.members.some((member) => member.pendingOutCents > 0 || member.pendingInCents > 0) ?? false;
  const pending = usePendingSettlements(householdId, { enabled: some && (options.enabled ?? true) });
  return pending.data ? proposedTotals(pending.data.items) : undefined;
}

/** Un pago con su estado, quién lo registró, quién lo resolvió y lo que puedo hacer con él (`can`). */
export function useSettlement(householdId: string, settlementId: string) {
  const api = useExpensesApi();
  return useQuery(api.settlements.get.queryOptions({ input: { householdId, settlementId } }));
}

/**
 * Errores que significan «lo que tienes en pantalla ya no es lo que hay en el servidor»: otra
 * versión (`SETTLEMENT_CONFLICT`), ya resuelta (`SETTLEMENT_NOT_PENDING`) o un `id` de alta
 * que ya existe con otro contenido (`CONFLICT`). Tras ellos se vuelve a leer todo.
 */
const STALE_CODES = new Set(["SETTLEMENT_CONFLICT", "SETTLEMENT_NOT_PENDING", "SETTLEMENT_NOT_CONFIRMED", "CONFLICT"]);

/** `true` si el error de la API es 409 `SETTLEMENT_CONFLICT` (la liquidación cambió desde que se cargó). */
export function isSettlementConflict(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "SETTLEMENT_CONFLICT";
}

/**
 * Declarar, editar, confirmar, rechazar, cancelar y anular. Exigen conexión: ninguna se
 * encola. Para que un reintento no duplique ni confirme lo que no se ha visto (RF-GAS-37 CA6,
 * RF-GAS-38 CA5, RF-GAS-39 CA4), quien llama envía en `create` el `id` generado al abrir el
 * formulario (`createId()`, el mismo en cada reintento) y en `update`, `confirm` y `reject`
 * el `updatedAt` de la liquidación que enseña (`expectedUpdatedAt`). Si el servidor dice que
 * la copia está desfasada, se vuelve a leer todo y el error queda en la mutación.
 */
export function useSettlementActions() {
  const api = useExpensesApi();
  const onSuccess = useInvalidateExpenses();
  const onError = (error: unknown) => {
    if (STALE_CODES.has(String((error as { code?: unknown } | null)?.code))) void onSuccess();
  };
  return {
    create: useMutation(api.settlements.create.mutationOptions({ onSuccess, onError })),
    update: useMutation(api.settlements.update.mutationOptions({ onSuccess, onError })),
    confirm: useMutation(api.settlements.confirm.mutationOptions({ onSuccess, onError })),
    reject: useMutation(api.settlements.reject.mutationOptions({ onSuccess, onError })),
    cancel: useMutation(api.settlements.cancel.mutationOptions({ onSuccess, onError })),
    void: useMutation(api.settlements.void.mutationOptions({ onSuccess, onError })),
  };
}
