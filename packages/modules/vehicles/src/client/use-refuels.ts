import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Repostajes, el más reciente primero, con el consumo del tramo que cierran. */
export function useRefuels(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useInfiniteQuery(
    api.refuels.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, vehicleId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un repostaje, con su coste. */
export function useRefuel(householdId: string, vehicleId: string, refuelId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.refuels.get.queryOptions({ input: { householdId, vehicleId, refuelId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateRefuel() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.refuels.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateRefuel() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.refuels.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveRefuel() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.refuels.remove.mutationOptions({ onSuccess: invalidate }));
}

/** Consumo por energía (RF-VEH-10); sin fechas, todo el historial (RF-VEH-11 a). */
export function useConsumption(householdId: string, vehicleId: string, range: { from?: string; to?: string } = {}, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useQuery(api.consumption.get.queryOptions({ input: { householdId, vehicleId, ...range }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}
