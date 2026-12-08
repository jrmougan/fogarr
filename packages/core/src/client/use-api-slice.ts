import type { AnyContractRouter, ContractRouterClient } from "@orpc/contract";
import type { RouterUtils } from "@orpc/tanstack-query";
import type { OwnerId } from "../kernel/entity-ref";
import type { CoreContract } from "../contract/routes";
import { useApiContext } from "./api-provider";

/** Utilidades de consulta (queryOptions, mutationOptions, claves) tipadas con un contrato. */
export type ApiSlice<TContract extends AnyContractRouter> = RouterUtils<ContractRouterClient<TContract>>;

/**
 * Rebanada del cliente de la API de un propietario, tipada con SU contrato. Un paquete de
 * módulo no puede importar `@fogarr/api`; obtiene así su parte:
 *
 *   export const useVehiclesApi = () => useApiSlice<typeof vehiclesContract>("vehicles");
 */
export function useApiSlice<TContract extends AnyContractRouter>(owner: OwnerId): ApiSlice<TContract> {
  const { utils } = useApiContext();
  const slice = utils[owner];
  if (!slice) throw new Error(`useApiSlice: el cliente de la API no tiene la rebanada "${owner}"`);
  return slice as ApiSlice<TContract>;
}

export const useCoreApi = () => useApiSlice<CoreContract>("core");
