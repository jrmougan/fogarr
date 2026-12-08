import type { AnyContractProcedure } from "@orpc/contract";
import type { RouteMeta } from "../contract/base";
import { useServerMeta } from "./use-server-meta";

/** Revisión de la API en la que apareció un procedimiento del contrato. */
export function procedureSince(procedure: AnyContractProcedure): number {
  const meta = procedure["~orpc"].meta as Partial<RouteMeta>;
  return meta.since ?? 1;
}

/** Función pura: ¿un servidor con esa revisión tiene ya el procedimiento? */
export function serverSupports(serverRevision: number, procedure: AnyContractProcedure): boolean {
  return serverRevision >= procedureSince(procedure);
}

/**
 * Antes de usar algo añadido al contrato después de `MIN_SERVER_REVISION`, la aplicación
 * comprueba que el servidor emparejado lo soporta. Mientras no se conoce la revisión del
 * servidor devuelve `false` (se oculta lo dudoso).
 */
export function useServerSupports(procedure: AnyContractProcedure): boolean {
  const { data } = useServerMeta();
  return data ? serverSupports(data.api.revision, procedure) : false;
}
