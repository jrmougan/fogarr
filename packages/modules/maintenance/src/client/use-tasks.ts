import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import type { TaskListInput, TemplateListInput } from "../domain/types";
import { useMaintenanceApi } from "./api";
import { useInvalidateMaintenance } from "./use-invalidate";

/** Tareas con filtros, por fecha prevista (RF-MAN-26). */
export function useTasks(householdId: string, filters: TaskListInput = {}, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useInfiniteQuery(
    api.tasks.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Una tarea con sus próximas fechas y sus últimas veces. */
export function useTask(householdId: string, taskId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.tasks.get.queryOptions({ input: { householdId, taskId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

/** Plantillas de sistema y del hogar; con `assetCategoryKey`, las sugeridas para esa categoría. */
export function useTaskTemplates(householdId: string, filters: TemplateListInput = {}, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.templates.list.queryOptions({ input: { householdId, ...filters }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateTask() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.tasks.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateTask() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.tasks.update.mutationOptions({ onSuccess: invalidate }));
}

/** Completa la ocurrencia que se ve (`occurrenceSeq`); en la aplicación va por la cola (`offline: true`). */
export function useCompleteTask() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.tasks.complete.mutationOptions({ onSuccess: invalidate }));
}

export function useSkipTask() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.tasks.skip.mutationOptions({ onSuccess: invalidate }));
}

export function useRescheduleTask() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.tasks.reschedule.mutationOptions({ onSuccess: invalidate }));
}

export function usePauseTask() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.tasks.pause.mutationOptions({ onSuccess: invalidate }));
}

export function useResumeTask() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.tasks.resume.mutationOptions({ onSuccess: invalidate }));
}

export function useAddSuppliesToList() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.tasks.addSuppliesToList.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveTask() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.tasks.remove.mutationOptions({ onSuccess: invalidate }));
}

export function useCreateTemplate() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.templates.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateTemplate() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.templates.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveTemplate() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.templates.remove.mutationOptions({ onSuccess: invalidate }));
}
