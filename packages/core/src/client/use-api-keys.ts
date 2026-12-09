import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCoreApi } from "./use-api-slice";

/** Mis claves de API sin revocar (`contract.core.apiKeys.list`). Solo con sesión web. */
export function useApiKeys() {
  const api = useCoreApi();
  return useQuery(api.apiKeys.list.queryOptions({ input: {}, staleTime: 0 }));
}

/**
 * Crea una clave de API (`contract.core.apiKeys.create`). La respuesta es la ÚNICA que lleva
 * la clave en claro: quien la usa la enseña una vez y no la guarda.
 */
export function useCreateApiKey() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(api.apiKeys.create.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.apiKeys.key() }) }));
}

/** Revoca una de mis claves de API (`contract.core.apiKeys.remove`). */
export function useRemoveApiKey() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(api.apiKeys.remove.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.apiKeys.key() }) }));
}
