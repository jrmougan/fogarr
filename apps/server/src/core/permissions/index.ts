// API pública de `@/core/permissions`. La evaluación ocurre SIEMPRE en el servidor; la
// regla pura está en `@fogarr/core/kernel` para que los clientes oculten controles con
// exactamente el mismo criterio.
import {
  DeniedError,
  ForbiddenError,
  PolicyError,
  buildPermissionIndex,
  evaluateOnResource,
  evaluatePermission,
  permissionDenial,
  type ModuleAccess,
  type ModuleDescriptor,
  type ModuleId,
  type PermissionDef,
  type PermissionDenial,
  type PermissionSubject,
} from "@fogarr/core/kernel";
import { isReadOnlyActor, type Actor, type HouseholdContext } from "@/core/kernel";

export type PermissionIndex = ReadonlyMap<string, PermissionDef>;

export function createPermissionIndex(descriptors: readonly ModuleDescriptor[]): PermissionIndex {
  return buildPermissionIndex(descriptors);
}

/** Construye `ctx.can` para un miembro. */
export function createCan(index: PermissionIndex, subject: PermissionSubject): (permission: string) => boolean {
  return (permission) => evaluatePermission(index, subject, permission);
}

/** Construye `ctx.denial` para un miembro: el motivo de la denegación, o `null`. */
export function createDenial(
  index: PermissionIndex,
  subject: PermissionSubject,
): (permission: string) => PermissionDenial | null {
  return (permission) => permissionDenial(index, subject, permission);
}

/** Escritura en un hogar archivado: 409 `HOUSEHOLD_NOT_WRITABLE` (docs/spec/01-nucleo.md, RF-NUC-25). */
export function householdNotWritable(): PolicyError {
  return new PolicyError("HOUSEHOLD_NOT_WRITABLE", "El hogar está archivado");
}

/** Escritura con una clave de API de solo lectura: 403 `API_KEY_READ_ONLY` (RF-NUC-141). */
export function apiKeyReadOnly(): DeniedError {
  return new DeniedError("API_KEY_READ_ONLY", "La clave de API solo permite leer");
}

export interface RequirePermissionOptions {
  /**
   * El permiso vale también con el hogar archivado. Solo para las excepciones que nombra la
   * especificación y que no caben en `ARCHIVED_WRITE_PERMISSIONS` porque comparten clave con
   * una escritura que sí se bloquea: listar y revocar invitaciones (RF-NUC-46).
   */
  evenArchived?: boolean;
}

/**
 * Primera línea de toda función pública de escritura de un servicio. Lanza `ForbiddenError`
 * (403) si el miembro no tiene el permiso, o 409 `HOUSEHOLD_NOT_WRITABLE` si lo tendría pero
 * el hogar está archivado, o 403 `API_KEY_READ_ONLY` si lo que lo impide es la clave de API.
 */
export function requirePermission(ctx: HouseholdContext, permission: string, options: RequirePermissionOptions = {}): void {
  const denial = ctx.denial(permission);
  if (denial === null) return;
  if (denial === "archived") {
    if (options.evenArchived) return;
    throw householdNotWritable();
  }
  if (denial === "readOnly") throw apiKeyReadOnly();
  throw new ForbiddenError("Sin permiso", { permission });
}

/** Para lo que escribe con un permiso de lectura: ni aun así con una clave que solo lee. */
export function requireWritingActor(actor: Actor): void {
  if (isReadOnlyActor(actor)) throw apiKeyReadOnly();
}

/**
 * Dar la propiedad de un hogar lo hace una persona, no una clave de API: con una robada, un cómplice
 * pasaría a propietario y borraría el hogar con SU contraseña (RF-NUC-28 y RF-NUC-35).
 */
export function requirePerson(actor: Actor): void {
  if (actor.kind !== "user") throw new ForbiddenError("Una clave de API no puede dar la propiedad de un hogar");
}

/**
 * Para las escrituras «propias», que no llevan permiso (editar mi ficha de miembro): en un
 * hogar archivado tampoco se admiten. Salir del hogar es la excepción y no la llama.
 */
export function requireWritable(ctx: HouseholdContext): void {
  requireWritingActor(ctx.actor);
  if (ctx.household.status === "ARCHIVED") throw householdNotWritable();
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
