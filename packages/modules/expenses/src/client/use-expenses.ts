import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useCoreApi, useInvalidateCosts, useInvalidateCostTargets } from "@fogarr/core/client";
import { useExpensesApi } from "./api";

// Hooks sin interfaz de los gastos: los usan igual la página web y la pantalla de la
// aplicación. Toda escritura del módulo cambia a la vez el listado, el resumen y los
// saldos: se da por caducado todo lo leído de Gastos.

/** Filtros del listado (`contract.expenses.expenses.list`); los vacíos no se envían. */
export interface ExpenseFilters {
  q?: string | undefined;
  categoryIds?: string[] | undefined;
  tagIds?: string[] | undefined;
  paidByMemberId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  /** «Con ticket» (RF-GAS-07): con imagen de ticket o con desglose. */
  hasReceipt?: boolean | undefined;
  /** Módulo del que procede el gasto (RF-GAS-07, RF-GAS-57). */
  originModule?: string | undefined;
}

/** Quita los filtros vacíos: la clave de la consulta no cambia por un campo en blanco. */
export function cleanFilters(filters: ExpenseFilters): ExpenseFilters {
  const q = filters.q?.trim();
  return {
    ...(q ? { q } : {}),
    ...(filters.categoryIds?.length ? { categoryIds: filters.categoryIds } : {}),
    ...(filters.tagIds?.length ? { tagIds: filters.tagIds } : {}),
    ...(filters.paidByMemberId ? { paidByMemberId: filters.paidByMemberId } : {}),
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    ...(filters.hasReceipt ? { hasReceipt: true } : {}),
    ...(filters.originModule ? { originModule: filters.originModule } : {}),
  };
}

/**
 * Caduca todo lo leído de Gastos (listado, detalle, saldos, categorías, etiquetas…), la actividad y los costes
 * del núcleo: los de un gasto con origen cambian con él (RF-NUC-128).
 */
export function useInvalidateExpenses(): () => Promise<void> {
  const api = useExpensesApi();
  const queryClient = useQueryClient();
  const invalidateCosts = useInvalidateCosts();
  const core = useCoreApi();
  return async () => {
    await Promise.all([queryClient.invalidateQueries({ queryKey: api.key() }), queryClient.invalidateQueries({ queryKey: core.activity.key() }), invalidateCosts()]);
  };
}

/** Primera página de gastos del hogar, sin filtros (`contract.expenses.expenses.list`). */
export function useExpenses(householdId: string, options: { limit?: number } = {}) {
  const api = useExpensesApi();
  return useQuery(api.expenses.list.queryOptions({ input: { householdId, ...(options.limit ? { limit: options.limit } : {}) } }));
}

/**
 * Listado con filtros, paginado por cursor (RF-GAS-07). Cada página trae el resumen del
 * filtro COMPLETO (número de gastos e importe total), calculado en el servidor.
 */
export function useExpenseList(householdId: string, filters: ExpenseFilters = {}, options: { limit?: number; includeSettlements?: boolean } = {}) {
  const api = useExpensesApi();
  const { hasReceipt, ...rest } = cleanFilters(filters);
  return useInfiniteQuery(
    api.expenses.list.infiniteOptions({
      input: (cursor: string | undefined) => ({
        householdId,
        ...rest,
        ...(hasReceipt ? { hasReceipt: "true" as const } : {}),
        ...(options.limit ? { limit: options.limit } : {}),
        // Cronología mezclada: cada página trae también los pagos de su tramo de fechas.
        ...(options.includeSettlements ? { include: "settlements" as const } : {}),
        ...(cursor ? { cursor } : {}),
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
  );
}

/** Un gasto con sus partes, etiquetas y resumen del reparto (`contract.expenses.expenses.get`). */
export function useExpense(householdId: string, expenseId: string) {
  const api = useExpensesApi();
  return useQuery(api.expenses.get.queryOptions({ input: { householdId, expenseId } }));
}

/**
 * Clave del formulario de edición de un gasto y «Volver a cargar» (RF-GAS-04 CA5). El formulario
 * fija la versión del gasto al abrirse; la clave NO sigue a `updatedAt`, así que ni una lectura
 * nueva de la consulta (al recuperar el foco, al vaciar la cola de la aplicación o al guardar)
 * lo vuelve a montar ni borra lo tecleado. Solo `reload` (tras un 409 `EXPENSE_CONFLICT`) lo
 * vuelve a leer y, con la respuesta, cambia la clave: el formulario empieza con la versión nueva.
 */
export function useExpenseFormKey(refetch: () => Promise<{ data?: { updatedAt: string } | undefined }>): { key: string; reload(): void } {
  const [reloaded, setReloaded] = useState<{ count: number; version: string }>({ count: 0, version: "" });
  return {
    key: `${reloaded.count}:${reloaded.version}`,
    reload: () => {
      void refetch().then((result) => setReloaded((current) => ({ count: current.count + 1, version: result.data?.updatedAt ?? "" })));
    },
  };
}

/** Registra un gasto (`contract.expenses.expenses.create`). */
export function useCreateExpense() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  return useMutation(api.expenses.create.mutationOptions({ onSuccess: invalidate }));
}

/** Edita un gasto (`contract.expenses.expenses.update`). Si está imputado, cambia lo gastado en su entidad. */
export function useUpdateExpense() {
  const api = useExpensesApi();
  const invalidate = useInvalidateExpenses();
  const invalidateTargets = useInvalidateCostTargets();
  return useMutation(
    api.expenses.update.mutationOptions({
      onSuccess: async () => {
        await Promise.all([invalidate(), invalidateTargets()]);
      },
    }),
  );
}

/** ¿La clave de una consulta de oRPC lleva en su entrada este `expenseId`? */
function isAboutExpense(queryKey: readonly unknown[], expenseId: string): boolean {
  return queryKey.some((part) => {
    if (typeof part !== "object" || part === null || !("input" in part)) return false;
    const input = (part as { input?: unknown }).input;
    return typeof input === "object" && input !== null && (input as { expenseId?: unknown }).expenseId === expenseId;
  });
}

/**
 * Elimina un gasto (`contract.expenses.expenses.remove`). Caduca todo lo leído de Gastos, pero
 * lo de ESE gasto (detalle, líneas del ticket…) sin volver a pedirlo: la pantalla que lo enseña
 * sigue montada hasta que se navega y, si lo pidiera, el servidor respondería 404. Si alguien
 * vuelve a abrirlo, se pide entonces y sale «no encontrado».
 */
export function useRemoveExpense() {
  const api = useExpensesApi();
  const queryClient = useQueryClient();
  const invalidateCosts = useInvalidateCosts();
  const invalidateTargets = useInvalidateCostTargets();
  return useMutation(
    api.expenses.remove.mutationOptions({
      onSuccess: async (_data, { expenseId }) => {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: api.key(), predicate: (query) => isAboutExpense(query.queryKey, expenseId), refetchType: "none" }),
          queryClient.invalidateQueries({ queryKey: api.key(), predicate: (query) => !isAboutExpense(query.queryKey, expenseId) }),
          invalidateCosts(),
          invalidateTargets(),
        ]);
      },
    }),
  );
}
