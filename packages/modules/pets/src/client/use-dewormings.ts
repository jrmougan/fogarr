import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Desparasitaciones. */
export function useDewormings(householdId: string, petId: string | undefined, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.dewormings.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...(petId ? { petId } : {}), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un registro. */
export function useDeworming(householdId: string, dewormingId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.dewormings.get.queryOptions({ input: { householdId, dewormingId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateDeworming() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.dewormings.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateDeworming() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.dewormings.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveDeworming() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.dewormings.remove.mutationOptions({ onSuccess: invalidate }));
}
