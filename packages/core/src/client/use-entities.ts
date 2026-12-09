import { useQuery } from "@tanstack/react-query";
import type { EntityRef } from "../kernel/entity-ref";
import { entityRefKey } from "../kernel/entity-ref";
import { useCoreApi } from "./use-api-slice";

/**
 * Título, icono y ruta de una lista de entidades (`contract.core.entities.resolve`,
 * RF-NUC-164), para pintar procedencias y enlaces entre módulos. Lo que no existe o el
 * miembro no puede ver no viene en la respuesta. Las referencias se ordenan para que la
 * clave de la consulta no dependa del orden en que se pidan; sin referencias no se pide nada.
 */
export function useResolvedEntities(householdId: string, refs: readonly EntityRef[]) {
  const api = useCoreApi();
  const sorted = [...refs].sort((a, b) => entityRefKey(a).localeCompare(entityRefKey(b)));
  return useQuery(api.entities.resolve.queryOptions({ input: { householdId, refs: sorted }, enabled: sorted.length > 0 }));
}
