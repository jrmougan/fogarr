import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCoreApi } from "@fogarr/core/client";
import { createId } from "@fogarr/core/lib/ids";
import type { ListItem, ListSnapshot } from "../domain/types";
import { useListsApi } from "./api";

// Hooks sin interfaz de Listas: los usan igual la página web y la pantalla de la aplicación.
// Toda escritura caduca lo leído del módulo (índice e instantáneas). El marcado es
// OPTIMISTA (RF-LIS-07 CA1, RF-LIS-10): se pinta al instante y se deshace si el servidor
// lo rechaza.

/**
 * Cada cuánto se vuelve a pedir la instantánea de una lista abierta (RF-LIS-16 CA3, web):
 * solo con la pestaña visible (TanStack Query no sondea en segundo plano) y, además, al
 * recuperar el foco. Sustituye al flujo SSE mientras el núcleo no tenga tiempo real.
 */
export const LIST_POLL_MS = 10_000;

/** Caduca todo lo leído de Listas y la actividad, que anota sus cambios. */
export function useInvalidateLists(): () => Promise<void> {
  const api = useListsApi();
  const queryClient = useQueryClient();
  const core = useCoreApi();
  return async () => {
    await Promise.all([queryClient.invalidateQueries({ queryKey: api.key() }), queryClient.invalidateQueries({ queryKey: core.activity.key() })]);
  };
}

/** Listas visibles del hogar con sus recuentos (`contract.lists.lists.list`). */
export function useLists(householdId: string, options: { archived?: boolean; poll?: boolean } = {}) {
  const api = useListsApi();
  return useQuery(
    api.lists.list.queryOptions({
      input: { householdId, ...(options.archived ? { archived: "true" as const } : {}) },
      ...(options.poll ? { staleTime: 0, refetchInterval: LIST_POLL_MS, refetchOnWindowFocus: true } : {}),
    }),
  );
}

/** Instantánea de una lista (`contract.lists.lists.get`), sondeada mientras está abierta. */
export function useListSnapshot(householdId: string, listId: string) {
  const api = useListsApi();
  return useQuery(api.lists.get.queryOptions({ input: { householdId, listId }, staleTime: 0, refetchInterval: LIST_POLL_MS, refetchOnWindowFocus: true }));
}

/** Vocabulario de pasillos (`contract.lists.aisles.list`): no cambia en la sesión. */
export function useAisles(householdId: string) {
  const api = useListsApi();
  return useQuery(api.aisles.list.queryOptions({ input: { householdId }, staleTime: 60 * 60 * 1000 }));
}

export function useCreateList() {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation(api.lists.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateList() {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation(api.lists.update.mutationOptions({ onSettled: invalidate }));
}

export function useDeleteList() {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation(api.lists.delete.mutationOptions({ onSuccess: invalidate }));
}

export function useArchiveList() {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation(api.lists.archive.mutationOptions({ onSettled: invalidate }));
}

export function useRestoreList() {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation(api.lists.restore.mutationOptions({ onSettled: invalidate }));
}

export function useReorderLists() {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation(api.lists.reorder.mutationOptions({ onSettled: invalidate }));
}

export function useClearChecked() {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation(api.lists.clearChecked.mutationOptions({ onSettled: invalidate }));
}

export function useResetList() {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation(api.lists.reset.mutationOptions({ onSettled: invalidate }));
}

/** Cambia en la caché la instantánea de una lista; devuelve la anterior para deshacer. */
function usePatchSnapshot(householdId: string, listId: string) {
  const api = useListsApi();
  const queryClient = useQueryClient();
  const queryKey = api.lists.get.queryOptions({ input: { householdId, listId } }).queryKey;
  return {
    async patch(update: (items: ListItem[]) => ListItem[]): Promise<ListSnapshot | undefined> {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<ListSnapshot>(queryKey);
      if (previous) queryClient.setQueryData<ListSnapshot>(queryKey, { ...previous, items: update(previous.items) });
      return previous;
    },
    restore(previous: ListSnapshot | undefined): void {
      if (previous) queryClient.setQueryData(queryKey, previous);
    },
  };
}

/**
 * Marca o desmarca un elemento con actualización OPTIMISTA y vuelta atrás si falla
 * (RF-LIS-10). Es una operación de intención: pide el estado deseado, nunca «alternar».
 */
export function useSetItemChecked(householdId: string, listId: string, memberId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  const snapshot = usePatchSnapshot(householdId, listId);
  return useMutation({
    mutationFn: ({ itemId, checked }: { itemId: string; checked: boolean }) => {
      const input = { householdId, listId, itemId };
      return checked ? api.items.check.call(input) : api.items.uncheck.call(input);
    },
    onMutate: ({ itemId, checked }) =>
      snapshot.patch((items) =>
        items.map((item) =>
          item.id === itemId ? { ...item, isChecked: checked, checkedByMemberId: checked ? memberId : null, checkedAt: checked ? new Date().toISOString() : null } : item,
        ),
      ),
    onError: (_error, _variables, previous) => snapshot.restore(previous),
    onSettled: invalidate,
  });
}

/**
 * Añade un elemento con un `id` generado en el cliente (RF-LIS-07 CA1 y CA5): aparece al
 * instante y, si la petición se repite, el servidor reconoce la misma alta.
 */
export function useAddItem(householdId: string, listId: string, memberId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  const snapshot = usePatchSnapshot(householdId, listId);
  return useMutation({
    mutationFn: (input: { id: string; name: string; quantity: string | null; unit: string | null }) =>
      api.items.create.call({ householdId, listId, id: input.id, name: input.name, ...(input.quantity ? { quantity: input.quantity } : {}), ...(input.unit ? { unit: input.unit } : {}) }),
    onMutate: (input) =>
      snapshot.patch((items) => [
        ...items,
        {
          id: input.id,
          listId,
          name: input.name,
          quantity: input.quantity,
          unit: input.unit,
          note: null,
          aisleKey: null,
          isChecked: false,
          checkedByMemberId: null,
          checkedAt: null,
          assignedToMemberId: null,
          sortOrder: Math.max(0, ...items.map((item) => item.sortOrder)) + 1,
          createdByMemberId: memberId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]),
    onError: (_error, _variables, previous) => snapshot.restore(previous),
    onSettled: invalidate,
  });
}

/** Identificador de cliente para una alta nueva. */
export const newItemId = (): string => createId();

export function useUpdateItem(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({
    mutationFn: (input: { itemId: string; name?: string; quantity?: string | null; unit?: string | null; note?: string | null; aisleKey?: string | null; assignedToMemberId?: string | null }) =>
      api.items.update.call({ householdId, listId, ...input }),
    onSettled: invalidate,
  });
}

/** Borra un elemento; la página lo oculta antes, durante los 5 s de «Deshacer» (RF-LIS-09 CA2). */
export function useDeleteItem(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({
    mutationFn: (itemId: string) => api.items.delete.call({ householdId, listId, itemId }),
    onSettled: invalidate,
  });
}

/** Reordena los elementos con actualización optimista (RF-LIS-13). */
export function useReorderItems(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  const snapshot = usePatchSnapshot(householdId, listId);
  return useMutation({
    mutationFn: (order: string[]) => api.items.reorder.call({ householdId, listId, order }),
    onMutate: (order) =>
      snapshot.patch((items) => {
        const position = new Map(order.map((id, index) => [id, index + 1]));
        return items.map((item) => ({ ...item, sortOrder: position.get(item.id) ?? item.sortOrder }));
      }),
    onError: (_error, _variables, previous) => snapshot.restore(previous),
    onSettled: invalidate,
  });
}
