import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Rutinas de cuidado. */
export function useCareTasks(householdId: string, petId: string | undefined, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.careTasks.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...(petId ? { petId } : {}), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un registro. */
export function useCareTask(householdId: string, careTaskId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.careTasks.get.queryOptions({ input: { householdId, careTaskId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateCareTask() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.careTasks.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateCareTask() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.careTasks.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveCareTask() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.careTasks.remove.mutationOptions({ onSuccess: invalidate }));
}
