import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Otros costes, el más reciente primero (RF-VEH-29). */
export function useOtherCosts(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useInfiniteQuery(
    api.otherCosts.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, vehicleId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un coste, con su gasto. */
export function useOtherCost(householdId: string, vehicleId: string, otherCostId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.otherCosts.get.queryOptions({ input: { householdId, vehicleId, otherCostId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateOtherCost() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.otherCosts.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateOtherCost() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.otherCosts.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveOtherCost() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.otherCosts.remove.mutationOptions({ onSuccess: invalidate }));
}
