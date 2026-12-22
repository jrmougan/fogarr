import { useMutation, useQuery } from "@tanstack/react-query";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

/** Ajustes del módulo. */
export function usePetsSettings(householdId: string, options: { enabled?: boolean } = {}) {
  const api = usePetsApi();
  return useQuery(api.settings.get.queryOptions({ input: { householdId }, ...(options.enabled === undefined ? {} : { enabled: options.enabled }) }));
}

export function useUpdatePetsSettings() {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  return useMutation(api.settings.update.mutationOptions({ onSuccess: invalidate }));
}
