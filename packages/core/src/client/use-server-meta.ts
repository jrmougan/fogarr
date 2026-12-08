import { useQuery } from "@tanstack/react-query";
import { useCoreApi } from "./use-api-slice";

/**
 * Identidad y versiones del servidor (`contract.core.meta.get`). Es el dato que la web y
 * la aplicación muestran con el mismo hook en el esqueleto (05-clientes-y-api.md, fase 0).
 */
export function useServerMeta() {
  const api = useCoreApi();
  return useQuery(api.meta.get.queryOptions({ input: {}, staleTime: 60_000 }));
}
