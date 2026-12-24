import { useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useCoreApi, useHouseholds, useInvalidateCosts, useInvalidateCostTargets } from "@fogarr/core/client";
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
 * Lo que hay que caducar cuando un gasto deja de existir en su hogar: todo lo leído de Gastos, pero lo de
 * ESE gasto (detalle, líneas del ticket…) sin volver a pedirlo: la pantalla que lo enseña sigue montada
 * hasta que se navega y, si lo pidiera, el servidor respondería 404. Si alguien vuelve a abrirlo, se
 * pide entonces y sale «no encontrado».
 */
function useInvalidateWithout(): (expenseId: string) => Promise<void> {
  const api = useExpensesApi();
  const queryClient = useQueryClient();
  const invalidateCosts = useInvalidateCosts();
  const invalidateTargets = useInvalidateCostTargets();
  return async (expenseId) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: api.key(), predicate: (query) => isAboutExpense(query.queryKey, expenseId), refetchType: "none" }),
      queryClient.invalidateQueries({ queryKey: api.key(), predicate: (query) => !isAboutExpense(query.queryKey, expenseId) }),
      invalidateCosts(),
      invalidateTargets(),
    ]);
  };
}

/** Elimina un gasto (`contract.expenses.expenses.remove`) sin volver a pedir su detalle. */
export function useRemoveExpense() {
  const api = useExpensesApi();
  const invalidateWithout = useInvalidateWithout();
  return useMutation(api.expenses.remove.mutationOptions({ onSuccess: (_data, { expenseId }) => invalidateWithout(expenseId) }));
}

/**
 * Pasa un gasto personal a un hogar compartido (`contract.expenses.expenses.share`, RF-GAS-08). El gasto
 * desaparece del hogar de origen: su detalle no se vuelve a pedir, tampoco si ya estaba pasado.
 */
export function useShareExpense() {
  const api = useExpensesApi();
  const invalidateWithout = useInvalidateWithout();
  return useMutation(
    api.expenses.share.mutationOptions({
      onSuccess: (_data, { expenseId }) => invalidateWithout(expenseId),
      onError: async (error, { expenseId }) => {
        if (alreadyShared(error)) await invalidateWithout(expenseId);
      },
    }),
  );
}

/** Dónde está un gasto que ya se había pasado, si el error es 409 `EXPENSE_ALREADY_SHARED`; si no, `null`. */
export function alreadyShared(error: unknown): { householdId: string; expenseId: string } | null {
  const { code, data } = (error ?? {}) as { code?: unknown; data?: { targetHouseholdId?: unknown; expenseId?: unknown } | null };
  if (code !== "EXPENSE_ALREADY_SHARED" || typeof data?.targetHouseholdId !== "string" || typeof data.expenseId !== "string") return null;
  return { householdId: data.targetHouseholdId, expenseId: data.expenseId };
}

/** Hogar al que se puede pasar un gasto personal. */
export interface ShareTarget {
  id: string;
  name: string;
}

/**
 * Hogares a los que se puede pasar un gasto del personal (RF-GAS-08): los del usuario, activos, compartidos,
 * con la misma moneda, Gastos activo y permiso para apuntar, y donde no sea invitado. La lista de hogares no
 * trae la moneda ni los módulos: se lee el detalle de cada candidato. Decide siempre el servidor.
 */
export function useShareTargets(currency: string): { targets: ShareTarget[]; isPending: boolean; isError: boolean; refetch(): void } {
  const core = useCoreApi();
  const households = useHouseholds();
  const candidates = (households.data?.items ?? []).filter((item) => item.type !== "PERSONAL" && item.status === "ACTIVE" && item.role !== "GUEST");
  const details = useQueries({ queries: candidates.map((item) => core.households.get.queryOptions({ input: { householdId: item.id } })) });
  const targets = details.flatMap(({ data }) =>
    data && data.currency === currency && data.permissions.includes("expenses.expense.create") && data.modules.some((module) => module.id === "expenses" && module.enabled && module.allowed) ? [{ id: data.id, name: data.name }] : [],
  );
  return {
    targets,
    isPending: households.isPending || details.some((detail) => detail.isPending),
    // Con algún destino leído se puede seguir, aunque otro haya fallado.
    isError: households.isError || (targets.length === 0 && details.some((detail) => detail.isError)),
    refetch: () => {
      void households.refetch();
      for (const detail of details) if (detail.isError) void detail.refetch();
    },
  };
}
