import { useMutation, useQuery } from "@tanstack/react-query";
import { useMaintenanceApi } from "./api";
import { useInvalidateMaintenance } from "./use-invalidate";

/** Tareas del hogar, por vencimiento (RF-MAN-61). Se marcan con `useCompleteReminder` del núcleo. */
export function useChores(householdId: string) {
  const api = useMaintenanceApi();
  return useQuery(api.chores.list.queryOptions({ input: { householdId } }));
}

/** Una tarea del hogar. */
export function useChore(householdId: string, choreId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.chores.get.queryOptions({ input: { householdId, choreId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateChore() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.chores.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateChore() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.chores.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveChore() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.chores.remove.mutationOptions({ onSuccess: invalidate }));
}
