import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useMaintenanceApi } from "./api";
import { useInvalidateMaintenance } from "./use-invalidate";

/** La pantalla de inicio en una petición (RF-MAN-49). Sin `propertyId`, todas las viviendas. */
export function useMaintenanceOverview(householdId: string, propertyId?: string) {
  const api = useMaintenanceApi();
  return useQuery(api.overview.get.queryOptions({ input: { householdId, ...(propertyId ? { propertyId } : {}) }, placeholderData: keepPreviousData }));
}

export function useMaintenanceSettings(householdId: string) {
  const api = useMaintenanceApi();
  return useQuery(api.settings.get.queryOptions({ input: { householdId } }));
}

export function useUpdateMaintenanceSettings() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.settings.set.mutationOptions({ onSuccess: invalidate }));
}
