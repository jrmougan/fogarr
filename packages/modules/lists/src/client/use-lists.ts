import { keepPreviousData, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCoreApi } from "@fogarr/core/client";
import { createId } from "@fogarr/core/lib/ids";
import type { AisleUpsertInput, ItemUpdateInput, ListItem, ListSnapshot } from "../domain/types";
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

/**
 * Caduca todo lo leído de Listas, la actividad, que anota sus cambios, y los recordatorios y la agenda:
 * marcar, asignar, borrar, archivar o cambiar quién ve una lista también mueve los de sus tareas (RF-LIS-23).
 */
export function useInvalidateLists(): () => Promise<void> {
  const api = useListsApi();
  const queryClient = useQueryClient();
  const core = useCoreApi();
  return async () => {
    await Promise.all([api.key(), core.activity.key(), core.reminders.key(), core.calendar.key()].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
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

/** Vocabulario de pasillos del hogar (`contract.lists.aisles.list`): cambia muy de tarde en tarde. */
export function useAisles(householdId: string) {
  const api = useListsApi();
  return useQuery(api.aisles.list.queryOptions({ input: { householdId }, staleTime: 60 * 1000 }));
}

/** Cambia un pasillo o crea uno propio (`customAisleKey(newItemId())`), solo con `lists.aisle.manage`. */
export function useUpsertAisle(householdId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (input: AisleUpsertInput & { key: string }) => api.aisles.upsert.call({ householdId, ...input }), onSettled: invalidate });
}

export function useDeleteAisle(householdId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (key: string) => api.aisles.delete.call({ householdId, key }), onSettled: invalidate });
}

export function useReorderAisles(householdId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (order: string[]) => api.aisles.reorder.call({ householdId, order }), onSettled: invalidate });
}

/**
 * Sugerencias para una lista (RF-LIS-20): las que casan con `query` o, vacía, «Frecuentes». Mientras
 * llega la siguiente se conserva la anterior. `enabled: false` en los tipos que no sugieren.
 */
export function useSuggestions(householdId: string, listId: string, query: string, options: { enabled: boolean }) {
  const api = useListsApi();
  const q = query.trim().slice(0, 200);
  return useQuery(api.suggestions.list.queryOptions({ input: { householdId, excludeListId: listId, ...(q ? { q } : {}) }, enabled: options.enabled, placeholderData: keepPreviousData }));
}

/** «No sugerir más», para todo el hogar. */
export function useHideSuggestion(householdId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (historyId: string) => api.suggestions.hide.call({ householdId, historyId }), onSettled: invalidate });
}

/** Añade una sección. El `id` es de cliente (`newItemId()`): repetir la petición no crea otra. */
export function useCreateSection(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (input: { id: string; name: string }) => api.sections.create.call({ householdId, listId, ...input }), onSettled: invalidate });
}

export function useUpdateSection(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (input: { sectionId: string; name: string }) => api.sections.update.call({ householdId, listId, ...input }), onSettled: invalidate });
}

export function useDeleteSection(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (sectionId: string) => api.sections.delete.call({ householdId, listId, sectionId }), onSettled: invalidate });
}

export function useReorderSections(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (order: string[]) => api.sections.reorder.call({ householdId, listId, order }), onSettled: invalidate });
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
  const queryClient = useQueryClient();
  const mutationKey = ["lists", "setItemChecked", householdId, listId];
  return useMutation({
    mutationKey,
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
    // Solo la última de varias seguidas vuelve a leer: la lectura de la primera desmarcaría un momento
    // las que siguen en camino. No se espera a que acabe, para que un fallo se diga enseguida.
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey }) === 1) void invalidate();
    },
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
    mutationFn: (input: { id: string; name: string; quantity: string | null; unit: string | null; sectionId?: string | null; dueDate?: string | null }) =>
      api.items.create.call({
        householdId,
        listId,
        id: input.id,
        name: input.name,
        ...(input.quantity ? { quantity: input.quantity } : {}),
        ...(input.unit ? { unit: input.unit } : {}),
        ...(input.sectionId ? { sectionId: input.sectionId } : {}),
        ...(input.dueDate ? { dueDate: input.dueDate } : {}),
      }),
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
          sectionId: input.sectionId ?? null,
          url: null,
          estimatedPriceCents: null,
          photoAttachmentId: null,
          dueDate: input.dueDate ?? null,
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
    mutationFn: (input: ItemUpdateInput & { itemId: string }) =>
      api.items.update.call({ householdId, listId, ...input }),
    onSettled: invalidate,
  });
}

interface AssignInput {
  itemId: string;
  assignedToMemberId: string | null;
}

/**
 * Asigna un elemento desde su fila (RF-LIS-15 CA4). Lo elegido se ve al instante con `applyPending`, que
 * superpone TODO lo que sigue en camino: un sondeo no lo borra y un rechazo lo quita solo. Las peticiones
 * de una lista van en serie (`scope`): si alguien se corrige, gana lo último que eligió.
 */
export function useAssignItem(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  const snapshot = usePatchSnapshot(householdId, listId);
  const queryClient = useQueryClient();
  const mutationKey = ["lists", "assignItem", householdId, listId];
  const apply = (items: ListItem[], { itemId, assignedToMemberId }: AssignInput) => items.map((item) => (item.id === itemId ? { ...item, assignedToMemberId } : item));
  const pending = useMutationState({ filters: { mutationKey, status: "pending" }, select: (mutation) => mutation.state.variables as AssignInput });
  const mutation = useMutation({
    mutationKey,
    scope: { id: mutationKey.join(":") },
    mutationFn: (input: AssignInput) => api.items.update.call({ householdId, listId, ...input }),
    onSuccess: async (_data, input) => {
      await snapshot.patch((items) => apply(items, input));
    },
    // Como al marcar: relee solo la última, y sin esperarla, para que un fallo se diga enseguida.
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey }) === 1) void invalidate();
    },
  });
  return { assign: mutation.mutateAsync, applyPending: (items: ListItem[]) => pending.reduce(apply, items) };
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
