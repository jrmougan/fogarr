import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Visitas al veterinario. */
export function useVisits(householdId: string, petId: string | undefined, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.visits.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...(petId ? { petId } : {}), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un registro. */
export function useVisit(householdId: string, visitId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.visits.get.queryOptions({ input: { householdId, visitId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateVisit() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.visits.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateVisit() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.visits.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveVisit() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.visits.remove.mutationOptions({ onSuccess: invalidate }));
}

export function useCompleteVisit() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.visits.complete.mutationOptions({ onSuccess: invalidate }));
}

export function useCancelVisit() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.visits.cancel.mutationOptions({ onSuccess: invalidate }));
}
