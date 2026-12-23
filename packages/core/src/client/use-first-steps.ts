import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCoreApi } from "./use-api-slice";

/** Mis primeros pasos en el hogar (`contract.core.firstSteps.get`, revisión 45). */
export function useFirstSteps(householdId: string) {
  const api = useCoreApi();
  // Los pasos se completan fuera del panel (ajustes, cuenta, el móvil): se vuelven a leer al entrar.
  return useQuery(api.firstSteps.get.queryOptions({ input: { householdId }, staleTime: 0 }));
}

/** Cierra para siempre mi tarjeta de primeros pasos (`contract.core.firstSteps.close`). */
export function useCloseFirstSteps() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.firstSteps.close.mutationOptions({
      onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: api.firstSteps.key() }), queryClient.invalidateQueries({ queryKey: api.households.key() })]),
    }),
  );
}
