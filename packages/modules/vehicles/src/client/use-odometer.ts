import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useVehiclesApi } from "./api";
import { useInvalidateVehicles } from "./use-invalidate";

/** Histórico de lecturas, la más reciente primero (RF-VEH-07). */
export function useOdometerReadings(householdId: string, vehicleId: string, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useInfiniteQuery(
    api.odometerReadings.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, vehicleId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

export function useCreateReading() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.odometerReadings.create.mutationOptions({ onSuccess: invalidate }));
}

/** Cambio de cuentakilómetros (RF-VEH-50). */
export function useReplaceOdometer() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.odometerReadings.replaceOdometer.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateReading() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.odometerReadings.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveReading() {
  const api = useVehiclesApi();
  const invalidate = useInvalidateVehicles();
  return useMutation(api.odometerReadings.remove.mutationOptions({ onSuccess: invalidate }));
}
