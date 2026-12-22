import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Multas, la más reciente primero (RF-VEH-27). */
export function useFines(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useInfiniteQuery(
    api.fines.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, vehicleId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Una multa, con su coste. */
export function useFine(householdId: string, vehicleId: string, fineId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.fines.get.queryOptions({ input: { householdId, vehicleId, fineId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateFine() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.fines.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateFine() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.fines.update.mutationOptions({ onSuccess: invalidate }));
}

export function usePayFine() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.fines.pay.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveFine() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.fines.remove.mutationOptions({ onSuccess: invalidate }));
}
