// Datos de Gastos en la aplicación: lecturas de la API (guardadas en la caché persistida, nivel
// `cache`) con las altas de la cola encima (`pending-expenses.ts`), y el alta por la cola
// (`@/core/outbox`), con o sin conexión (RF-GAS-75).
//
// Diferencia con la web: aquí el alta SIEMPRE pasa por la cola, también con conexión: un solo
// camino, el mismo `id` de cliente y el mismo `Idempotency-Key` en cada reintento. Editar,
// borrar y todo lo de los pagos exigen conexión (RF-GAS-75 CA5) y van directos con los hooks
// compartidos de `@fogarr/module-expenses/client`.
import { useMemo } from "react";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useExpenseList } from "@fogarr/module-expenses/client/use-expenses";
import { useExpensesSettings, useMemberProfiles } from "@fogarr/module-expenses/client/use-settings";
import { useTags } from "@fogarr/module-expenses/client/use-tags";
import type { ExpenseCreateInput, ExpenseListOutput } from "@fogarr/module-expenses/domain/types";
import type { InfiniteData } from "@tanstack/react-query";
import { useOnline } from "@/core/cache";
import { useOutbox, type SentHandler } from "@/core/outbox";
import { confirmedExpense, CREATE_EXPENSE_PROCEDURE, failedExpensesFor, insertConfirmedExpense, isUnfilteredListInput, pendingExpensesFor } from "./pending-expenses";

/** Gastos por página de la cronología (pendiente de confirmar). */
export const TIMELINE_LIMIT = 30;

/**
 * Cronología del hogar (RF-GAS-07, sin filtros): lo último del servidor, paginado, con las altas
 * de la cola arriba («Pendiente de enviar»). Sin conexión enseña lo guardado.
 */
export function useExpenseTimeline(householdId: string) {
  const online = useOnline();
  const query = useExpenseList(householdId, {}, { limit: TIMELINE_LIMIT });
  const { entries } = useOutbox();
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const pending = useMemo(() => pendingExpensesFor(entries, householdId, new Set(items.map((item) => item.id))), [entries, householdId, items]);
  const failedCount = useMemo(() => failedExpensesFor(entries, householdId), [entries, householdId]);
  return {
    query,
    items,
    pending,
    failedCount,
    online,
    /** Cuándo llegó lo que se ve del servidor (para «actualizado hace N min»). */
    updatedAt: query.dataUpdatedAt > 0 ? query.dataUpdatedAt : null,
  };
}

/**
 * Lo que necesita el formulario de alta y de edición. Pedirlo al abrir Gastos lo deja en la
 * caché persistida, así que se puede apuntar sin conexión (apartado 6.6); si nunca se cargó, el
 * formulario lo dice en lugar de ofrecer un alta que no sabría repartir.
 */
export function useExpenseFormData(householdId: string) {
  const household = useHousehold(householdId);
  const members = useMembers(householdId, { includeInactive: true });
  const categories = useCategories(householdId);
  const tags = useTags(householdId);
  const profiles = useMemberProfiles(householdId);
  const settings = useExpensesSettings(householdId);
  const queries = [household, members, categories, tags, profiles, settings] as const;
  const data =
    household.data && members.data && categories.data && tags.data && profiles.data && settings.data
      ? {
          household: household.data,
          members: members.data.items,
          categories: categories.data.items,
          tags: tags.data.items,
          profiles: profiles.data.items,
          defaultStrategy: settings.data.defaultSplitStrategy === "SHARES" ? ("SHARES" as const) : ("EQUAL" as const),
        }
      : null;
  return {
    data,
    isError: data === null && queries.some((query) => query.isError),
    retry: () => queries.forEach((query) => void query.refetch()),
  };
}

export type ExpenseFormData = NonNullable<ReturnType<typeof useExpenseFormData>["data"]>;

/**
 * El alta por la cola. La entrada lleva el `id` de cliente (RF-GAS-01 CA6): aunque se reintente,
 * el servidor crea un único gasto. `label` es cómo se ve en «Pendientes».
 */
export function useExpenseCreate(householdId: string) {
  const outbox = useOutbox();
  return useMemo(
    () => ({
      available: outbox.active,
      create(input: ExpenseCreateInput, label: { description: string; amount: string }) {
        return outbox.enqueue({
          householdId,
          procedure: CREATE_EXPENSE_PROCEDURE,
          input: { householdId, ...input },
          display: { key: "expenses.outbox.create", values: label },
        });
      },
    }),
    [householdId, outbox],
  );
}

/**
 * El servidor confirmó un alta: el gasto entra ya en el detalle y en las cronologías guardadas
 * del hogar (sin parpadeo hasta la lectura siguiente, que la cola pide al terminar).
 */
export const onExpensesSent: SentHandler = ({ entry, result, queryClient, api }) => {
  const expense = confirmedExpense(entry, result);
  if (!expense) return;
  const householdId = entry.householdId;
  queryClient.setQueryData(api.expenses.expenses.get.queryKey({ input: { householdId, expenseId: expense.id } }), expense);
  const lists = queryClient.getQueriesData<ExpenseListOutput | InfiniteData<ExpenseListOutput, unknown>>({ queryKey: api.expenses.expenses.list.key({ input: { householdId } }) });
  for (const [queryKey, data] of lists) {
    const options = queryKey[1] as { input?: unknown } | undefined;
    if (!data || !isUnfilteredListInput(options?.input)) continue;
    const next = insertConfirmedExpense(data, expense);
    if (next) queryClient.setQueryData(queryKey, next);
  }
};
