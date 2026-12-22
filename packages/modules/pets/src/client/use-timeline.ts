import { useInfiniteQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";

/** Cartilla cronológica (RF-MAS-22). `kinds`, separados por comas. */
export function useTimeline(householdId: string, petId: string, kinds: string | undefined, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.pets.timeline.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, petId, ...(kinds ? { kinds } : {}), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}
