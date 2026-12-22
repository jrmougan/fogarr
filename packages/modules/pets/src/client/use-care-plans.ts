import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Pautas preventivas; sin mascota, las del hogar. */
export function useCarePlans(householdId: string, petId: string | undefined, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.carePlans.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...(petId ? { petId } : {}), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un registro. */
export function useCarePlan(householdId: string, carePlanId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.carePlans.get.queryOptions({ input: { householdId, carePlanId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateCarePlan() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.carePlans.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateCarePlan() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.carePlans.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveCarePlan() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.carePlans.remove.mutationOptions({ onSuccess: invalidate }));
}

/** Pautas sugeridas para una especie; hoy, ninguna (RF-MAS-32 e). */
export function useCarePlanTemplates(householdId: string, speciesKey: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.carePlanTemplates.list.queryOptions({ input: { householdId, speciesKey }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}
