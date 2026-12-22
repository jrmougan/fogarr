import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Inspecciones, la más reciente primero (RF-VEH-21). */
export function useInspections(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useInfiniteQuery(
    api.inspections.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, vehicleId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Una inspección, con su coste. */
export function useInspection(householdId: string, vehicleId: string, inspectionId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.inspections.get.queryOptions({ input: { householdId, vehicleId, inspectionId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateInspection() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.inspections.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateInspection() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.inspections.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveInspection() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.inspections.remove.mutationOptions({ onSuccess: invalidate }));
}
