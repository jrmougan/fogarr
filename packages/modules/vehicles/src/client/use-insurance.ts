import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Pólizas, la que vence más tarde primero (RF-VEH-23). */
export function useInsurancePolicies(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useInfiniteQuery(
    api.insurancePolicies.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, vehicleId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Una póliza, con su coste. */
export function useInsurancePolicy(householdId: string, vehicleId: string, policyId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.insurancePolicies.get.queryOptions({ input: { householdId, vehicleId, policyId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateInsurancePolicy() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.insurancePolicies.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateInsurancePolicy() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.insurancePolicies.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveInsurancePolicy() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.insurancePolicies.remove.mutationOptions({ onSuccess: invalidate }));
}

/** Renueva: póliza nueva al día siguiente de vencer esta (RF-VEH-24). */
export function useRenewInsurancePolicy() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.insurancePolicies.renew.mutationOptions({ onSuccess: invalidate }));
}
