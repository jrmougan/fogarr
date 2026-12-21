import { useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Plan de mantenimiento, por urgencia (RF-VEH-13 y RF-VEH-14). */
export function useServicePlans(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.servicePlans.list.queryOptions({ input: { householdId, vehicleId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateServicePlan() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.servicePlans.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateServicePlan() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.servicePlans.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveServicePlan() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.servicePlans.remove.mutationOptions({ onSuccess: invalidate }));
}
