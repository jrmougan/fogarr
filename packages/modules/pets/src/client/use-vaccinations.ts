import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Vacunas puestas. */
export function useVaccinations(householdId: string, petId: string | undefined, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.vaccinations.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...(petId ? { petId } : {}), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un registro. */
export function useVaccination(householdId: string, vaccinationId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.vaccinations.get.queryOptions({ input: { householdId, vaccinationId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateVaccination() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.vaccinations.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateVaccination() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.vaccinations.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveVaccination() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.vaccinations.remove.mutationOptions({ onSuccess: invalidate }));
}
