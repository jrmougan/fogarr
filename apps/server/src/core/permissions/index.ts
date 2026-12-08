// API pública de `@/core/permissions`. La evaluación ocurre SIEMPRE en el servidor; la
// regla pura está en `@fogarr/core/kernel` para que los clientes oculten controles con
// exactamente el mismo criterio.
import {
  ForbiddenError,
  buildPermissionIndex,
  evaluateOnResource,
  evaluatePermission,
  type ModuleAccess,
  type ModuleDescriptor,
  type ModuleId,
  type PermissionDef,
  type PermissionSubject,
} from "@fogarr/core/kernel";
import type { HouseholdContext } from "@/core/kernel";

export type PermissionIndex = ReadonlyMap<string, PermissionDef>;

export function createPermissionIndex(descriptors: readonly ModuleDescriptor[]): PermissionIndex {
  return buildPermissionIndex(descriptors);
}

/** Construye `ctx.can` para un miembro. */
export function createCan(index: PermissionIndex, subject: PermissionSubject): (permission: string) => boolean {
  return (permission) => evaluatePermission(index, subject, permission);
}

/**
 * Primera línea de toda función pública de escritura de un servicio:
 * lanza `ForbiddenError` (403) si el miembro no tiene el permiso.
 */
export function requirePermission(ctx: HouseholdContext, permission: string): void {
  if (!ctx.can(permission)) {
    throw new ForbiddenError("Sin permiso", { permission });
  }
}

/**
 * Comprobación sobre un recurso concreto para permisos `ownOnly`: por debajo de ADMIN
 * solo aplica a recursos creados por el propio miembro.
 */
export function canOnResource(
  index: PermissionIndex,
  ctx: HouseholdContext,
  subject: PermissionSubject,
  permission: string,
  resource: { createdByMemberId: string | null },
): boolean {
  return evaluateOnResource(index, { ...subject, memberId: ctx.member.id }, permission, resource);
}

export type { ModuleAccess, ModuleId, PermissionSubject };
