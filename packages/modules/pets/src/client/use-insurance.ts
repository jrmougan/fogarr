import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Pólizas del hogar o, con `petId`, las que cubren a una mascota (RF-MAS-70). */
export function useInsurancePolicies(householdId: string, petId?: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.insurancePolicies.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...(petId ? { petId } : {}), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Una póliza. */
export function useInsurancePolicy(householdId: string, policyId: string) {
  const api = usePetsApi();
  return useQuery(api.insurancePolicies.get.queryOptions({ input: { householdId, policyId } }));
}

export function useCreateInsurancePolicy() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.insurancePolicies.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateInsurancePolicy() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.insurancePolicies.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveInsurancePolicy() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.insurancePolicies.remove.mutationOptions({ onSuccess: invalidate }));
}

/** «Renovada» (RF-MAS-71). */
export function useRenewInsurancePolicy() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.insurancePolicies.renew.mutationOptions({ onSuccess: invalidate }));
}
