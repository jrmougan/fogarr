import { useInfiniteQuery } from "@tanstack/react-query";
import type { TimelineKind } from "../domain/types";
import { useVehiclesApi } from "./api";

/** Historial unificado, lo más reciente primero. */
export function useVehicleTimeline(householdId: string, vehicleId: string, filters: { kind?: TimelineKind } = {}, options: { enabled?: boolean } = {}) {
  const api = useVehiclesApi();
  return useInfiniteQuery(
    api.timeline.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, vehicleId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}
