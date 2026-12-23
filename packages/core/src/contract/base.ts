import { oc } from "@orpc/contract";
import { z } from "zod";
import type { OwnerId } from "../kernel/entity-ref";
import { commonErrors } from "./errors";

/** Metadatos de toda ruta del contrato (05-clientes-y-api.md, apartado 2.2). */
export interface RouteMeta {
  /** Guarda de módulo activo (omitido en rutas sin hogar). */
  module?: OwnerId;
  /** Clave de permiso exigida. */
  permission?: string;
  /** Sin autenticación (solo meta, health y emparejamiento). */
  public?: boolean;
  /**
   * Administración de la instancia: exige una SESIÓN WEB de un administrador activo. A cualquier
   * otro le responde 404, como una ruta que no existe (RF-NUC-67).
   */
  admin?: boolean;
  /** Revisión de la API en la que apareció. */
  since: number;
  /** La aplicación puede encolarla sin conexión. */
  offline?: boolean;
}

export const base = oc.$meta<RouteMeta>({ since: 1 }).errors(commonErrors);

export const householdRoute = <TPath extends string>(path: TPath) =>
  `/households/{householdId}${path}` as const;

/** Toda ruta de hogar incluye `householdId` en la entrada. */
export const householdParams = z.object({ householdId: z.string().min(1).max(64) });
