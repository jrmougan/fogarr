import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Medicación. */
export function useMedications(householdId: string, petId: string | undefined, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.medications.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, ...(petId ? { petId } : {}), ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}

/** Un registro. */
export function useMedication(householdId: string, medicationId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.medications.get.queryOptions({ input: { householdId, medicationId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useCreateMedication() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.medications.create.mutationOptions({ onSuccess: invalidate }));
}

export function useUpdateMedication() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.medications.update.mutationOptions({ onSuccess: invalidate }));
}

export function useRemoveMedication() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.medications.remove.mutationOptions({ onSuccess: invalidate }));
}

export function usePauseMedication() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.medications.pause.mutationOptions({ onSuccess: invalidate }));
}

export function useResumeMedication() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.medications.resume.mutationOptions({ onSuccess: invalidate }));
}

export function useFinishMedication() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.medications.finish.mutationOptions({ onSuccess: invalidate }));
}

/** Tomas marcadas de una medicación. */
export function useMedicationDoses(householdId: string, medicationId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useInfiniteQuery(
    api.medicationDoses.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ householdId, medicationId, ...(cursor ? { cursor } : {}) }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    }),
  );
}
