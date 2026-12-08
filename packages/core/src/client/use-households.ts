import { useQuery } from "@tanstack/react-query";
import { useCoreApi } from "./use-api-slice";

/** Hogar, miembro actual, módulos y permisos efectivos (`contract.core.households.get`). */
export function useHousehold(householdId: string) {
  const api = useCoreApi();
  return useQuery(api.households.get.queryOptions({ input: { householdId } }));
}

/** Módulos del hogar y su estado (`contract.core.modules.list`). */
export function useHouseholdModules(householdId: string) {
  const api = useCoreApi();
  return useQuery(api.modules.list.queryOptions({ input: { householdId } }));
}

/**
 * Permiso efectivo del miembro actual. Solo sirve para ocultar o desactivar controles:
 * la evaluación real ocurre siempre en el servidor.
 */
export function useCan(householdId: string, permission: string): boolean {
  const { data } = useHousehold(householdId);
  return data?.permissions.includes(permission) ?? false;
}

// TODO(core): `useHouseholds()` (lista de hogares del usuario) cuando exista
// `contract.core.households.list`, que requiere autenticación.
