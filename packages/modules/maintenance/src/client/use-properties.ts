import { useMutation, useQuery } from "@tanstack/react-query";
import { useMaintenanceApi } from "./api";
import { useInvalidateMaintenance } from "./use-invalidate";

/** Viviendas del hogar con sus estancias (`contract.maintenance.properties.list`), por defecto sin archivar. */
export function useProperties(householdId: string, options: { includeArchived?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.properties.list.queryOptions({ input: { householdId, limit: 100, ...(options.includeArchived ? { includeArchived: true } : {}) } }));
}

/** Una vivienda. */
export function useProperty(householdId: string, propertyId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.properties.get.queryOptions({ input: { householdId, propertyId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateProperty() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.properties.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateProperty() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.properties.update.mutationOptions({ onSuccess: invalidate }));
}

export function useArchiveProperty() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.properties.archive.mutationOptions({ onSuccess: invalidate }));
}

export function useUnarchiveProperty() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.properties.unarchive.mutationOptions({ onSuccess: invalidate }));
}

export function useSetDefaultProperty() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.properties.setDefault.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveProperty() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.properties.remove.mutationOptions({ onSuccess: invalidate }));
}

export function useCreateRoom() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.rooms.create.mutationOptions({ onSuccess: invalidate }));
}

export function useReorderRooms() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.rooms.reorder.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateRoom() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.rooms.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveRoom() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.rooms.remove.mutationOptions({ onSuccess: invalidate }));
}
