import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Intervenciones, la más reciente primero (RF-VEH-16). */
export function useServiceRecords(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useInfiniteQuery(
    api.serviceRecords.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, vehicleId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Una intervención, con su coste y los planes que cumplió. */
export function useServiceRecord(householdId: string, vehicleId: string, serviceRecordId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.serviceRecords.get.queryOptions({ input: { householdId, vehicleId, serviceRecordId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateServiceRecord() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.serviceRecords.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateServiceRecord() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.serviceRecords.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveServiceRecord() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.serviceRecords.remove.mutationOptions({ onSuccess: invalidate }));
}
