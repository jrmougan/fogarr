import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Pesajes, del último al más antiguo. */
export function useWeights(householdId: string, petId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.weights.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, petId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

export function useCreateWeight() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.weights.create.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveWeight() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.weights.remove.mutationOptions({ onSuccess: invalidate }));
}
