import { useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Ajustes del módulo. */
export function useVehiclesSettings(householdId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.settings.get.queryOptions({ input: { householdId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useUpdateVehiclesSettings() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.settings.update.mutationOptions({ onSuccess: invalidate }));
}

/** Ruta canónica de un registro del que solo se conoce la referencia (apartado 4.4). */
export function useLocateVehicleEntity(householdId: string, entityType: string, entityId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.entities.locate.queryOptions({ input: { householdId, entityType, entityId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}
