import { useMutation, useQuery } from "@tanstack/react-query";
import type { HiddenSuggestion, RecurrenceInput, TemplateCreateInput, TemplateUpdateInput } from "../domain/types";
import { useListsApi } from "./api";
import { useInvalidateLists } from "./use-lists";

// Hooks sin interfaz para organizar las listas: con quién se comparten (RF-LIS-26), plantillas (RF-LIS-21),
// repetición (RF-LIS-22) y artículos que ya no se sugieren (RF-LIS-20 CA5).

/** Cambia con quién se comparte una lista restringida: se manda la lista entera, sin quien la creó. */
export function useSetListMembers(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (memberIds: string[]) => api.lists.setMembers.call({ householdId, listId, memberIds }), onSettled: invalidate });
}

export function useTemplates(householdId: string, options: { enabled?: boolean } = {}) {
  const api = useListsApi();
  return useQuery(api.templates.list.queryOptions({ input: { householdId }, enabled: options.enabled ?? true }));
}

/** Una plantilla para editarla. No se guarda en la caché: se edita siempre sobre lo último del servidor. */
export function useTemplate(householdId: string, templateId: string) {
  const api = useListsApi();
  return useQuery(api.templates.get.queryOptions({ input: { householdId, templateId }, gcTime: 0, staleTime: Infinity }));
}

/** Crea una plantilla, a mano o desde una lista. El `id` es de cliente (`newItemId()`): repetir la petición no crea otra. */
export function useCreateTemplate(householdId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (input: TemplateCreateInput & { id: string }) => api.templates.create.call({ householdId, ...input }), onSuccess: invalidate });
}

export function useUpdateTemplate(householdId: string, templateId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (input: TemplateUpdateInput) => api.templates.update.call({ householdId, templateId, ...input }), onSuccess: invalidate });
}

export function useDeleteTemplate(householdId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (templateId: string) => api.templates.delete.call({ householdId, templateId }), onSettled: invalidate });
}

/** Añade a una lista lo de una plantilla que no esté ya pendiente (RF-LIS-21 CA3). */
export function useApplyTemplate(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (templateId: string) => api.lists.applyTemplate.call({ householdId, listId, templateId }), onSettled: invalidate });
}

/** Cada cuánto se repite una lista, si se repite. La ve cualquiera que vea la lista. */
export function useRecurrence(householdId: string, listId: string, options: { enabled?: boolean } = {}) {
  const api = useListsApi();
  return useQuery(api.recurrence.get.queryOptions({ input: { householdId, listId }, enabled: options.enabled ?? true }));
}

export function useSetRecurrence(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: (input: RecurrenceInput) => api.recurrence.set.call({ householdId, listId, ...input }), onSettled: invalidate });
}

export function useRemoveRecurrence(householdId: string, listId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({ mutationFn: () => api.recurrence.remove.call({ householdId, listId }), onSettled: invalidate });
}

/** Artículos que el hogar ha dejado de sugerir. */
export function useHiddenSuggestions(householdId: string) {
  const api = useListsApi();
  return useQuery(api.suggestions.listHidden.queryOptions({ input: { householdId } }));
}

export function useRestoreSuggestion(householdId: string) {
  const api = useListsApi();
  const invalidate = useInvalidateLists();
  return useMutation({
    mutationFn: async (item: Pick<HiddenSuggestion, "id" | "name">) => {
      await api.suggestions.restore.call({ householdId, historyId: item.id });
      return { name: item.name };
    },
    onSettled: invalidate,
  });
}
