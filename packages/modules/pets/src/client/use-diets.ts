import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Dietas de una mascota, la vigente primero (RF-MAS-90). */
export function useDiets(householdId: string, petId: string) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.diets.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, petId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
  );
}

export function useCreateDiet() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.diets.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateDiet() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.diets.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveDiet() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.diets.remove.mutationOptions({ onSuccess: invalidate }));
}
