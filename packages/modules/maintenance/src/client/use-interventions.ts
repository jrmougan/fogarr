import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import type { InterventionListInput } from "../domain/types";
import { useMaintenanceApi } from "./api";
import { useInvalidateMaintenance } from "./use-invalidate";

/** Trabajos hechos con filtros y total (RF-MAN-41). */
export function useInterventions(householdId: string, filters: InterventionListInput = {}, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useInfiniteQuery(
    api.interventions.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...filters, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un trabajo hecho, con su coste. */
export function useIntervention(householdId: string, interventionId: string, options: { enabled?: boolean } = {}) {
  const api = useMaintenanceApi();
  return useQuery(api.interventions.get.queryOptions({ input: { householdId, interventionId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateIntervention() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.interventions.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateIntervention() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.interventions.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveIntervention() {
  const api = useMaintenanceApi();
  const invalidate = useInvalidateMaintenance();
  return useMutation(api.interventions.remove.mutationOptions({ onSuccess: invalidate }));
}
