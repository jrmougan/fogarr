import type { ModuleDescriptor, PermissionDef } from "./module";
import { isModuleId, type ModuleId, type OwnerId } from "./entity-ref";
import { roleAtLeast, type HouseholdStatus, type MemberRole, type ModuleAccess } from "./roles";

/**
 * Permisos del núcleo (03-tenancy-y-seguridad.md, apartado 3, ampliados por
 * docs/spec/01-nucleo.md, apartado 7). Los de módulo salen de cada descriptor.
 */
export const CORE_PERMISSIONS: PermissionDef[] = [
  { key: "core.household.read", labelKey: "core.perm.householdRead", minRole: "GUEST" },
  { key: "core.household.update", labelKey: "core.perm.householdUpdate", minRole: "ADMIN" },
  { key: "core.household.manageModules", labelKey: "core.perm.householdManageModules", minRole: "ADMIN" },
  { key: "core.household.archive", labelKey: "core.perm.householdArchive", minRole: "OWNER" },
  { key: "core.household.delete", labelKey: "core.perm.householdDelete", minRole: "OWNER" },
  { key: "core.household.transferOwnership", labelKey: "core.perm.householdTransferOwnership", minRole: "OWNER" },
  { key: "core.household.export", labelKey: "core.perm.householdExport", minRole: "OWNER" },
  { key: "core.member.invite", labelKey: "core.perm.memberInvite", minRole: "ADMIN" },
  { key: "core.member.manage", labelKey: "core.perm.memberManage", minRole: "ADMIN" },
  { key: "core.member.createManaged", labelKey: "core.perm.memberCreateManaged", minRole: "ADMIN" },
  // GUEST: un invitado fotografía tickets, como en killbill (03-tenancy-y-seguridad.md, apartado 3).
  { key: "core.attachment.upload", labelKey: "core.perm.attachmentUpload", minRole: "GUEST" },
  { key: "core.attachment.delete", labelKey: "core.perm.attachmentDelete", minRole: "GUEST", ownOnly: true },
  { key: "core.reminder.create", labelKey: "core.perm.reminderCreate", minRole: "LIMITED" },
  { key: "core.reminder.complete", labelKey: "core.perm.reminderComplete", minRole: "LIMITED" },
  { key: "core.reminder.update", labelKey: "core.perm.reminderUpdate", minRole: "MEMBER" },
  { key: "core.activity.read", labelKey: "core.perm.activityRead", minRole: "LIMITED" },
  { key: "core.calendar.read", labelKey: "core.perm.calendarRead", minRole: "LIMITED" },
];

/** Propietario de una clave de permiso: su primer segmento. */
export function permissionOwner(key: string): OwnerId | null {
  const owner = key.split(".")[0] ?? "";
  if (owner === "core") return "core";
  return isModuleId(owner) ? owner : null;
}

/** Una clave es de lectura si su acción (último segmento) es `read`. */
export function isReadPermission(key: string): boolean {
  return key.split(".").at(-1) === "read";
}

export interface PermissionSubject {
  role: MemberRole;
  householdStatus: HouseholdStatus;
  /** Módulos activos en el hogar. */
  enabledModules: ReadonlySet<ModuleId>;
  /** Filas de `core_member_module_access` del miembro; la ausencia de fila no restringe. */
  moduleAccess?: Partial<Record<ModuleId, ModuleAccess>>;
}

/** Índice clave → definición con los permisos del núcleo y de los descriptores dados. */
export function buildPermissionIndex(
  descriptors: readonly ModuleDescriptor[],
): ReadonlyMap<string, PermissionDef> {
  const index = new Map<string, PermissionDef>();
  for (const permission of CORE_PERMISSIONS) index.set(permission.key, permission);
  for (const descriptor of descriptors) {
    for (const permission of descriptor.permissions) index.set(permission.key, permission);
  }
  return index;
}

/**
 * Evaluación pura de `ctx.can(key)`, en el orden de 02-arquitectura-modular.md, apartado 6.2:
 * (1) módulo propietario activo; (2) estado del hogar; (3) acceso por miembro y módulo;
 * (4) rol del miembro >= rol mínimo. Una clave desconocida se deniega siempre.
 *
 * `ownOnly` NO se resuelve aquí: lo comprueba `canOnResource` con el recurso concreto.
 * El estado `SETTLING` lo decide el módulo de gastos en sus servicios.
 */
export function evaluatePermission(
  index: ReadonlyMap<string, PermissionDef>,
  subject: PermissionSubject,
  key: string,
): boolean {
  const definition = index.get(key);
  const owner = permissionOwner(key);
  if (!definition || !owner) return false;

  if (owner !== "core") {
    if (!subject.enabledModules.has(owner)) return false;
    const access = subject.moduleAccess?.[owner];
    if (access === "NONE") return false;
    if (access === "READ" && !isReadPermission(key)) return false;
  }
  if (subject.householdStatus === "ARCHIVED" && !isReadPermission(key)) return false;

  return roleAtLeast(subject.role, definition.minRole);
}

/**
 * Comprobación sobre un recurso concreto para permisos `ownOnly`: por debajo de ADMIN
 * solo aplica a recursos creados por el propio miembro.
 */
export function evaluateOnResource(
  index: ReadonlyMap<string, PermissionDef>,
  subject: PermissionSubject & { memberId: string },
  key: string,
  resource: { createdByMemberId: string | null },
): boolean {
  if (!evaluatePermission(index, subject, key)) return false;
  const definition = index.get(key);
  if (!definition?.ownOnly) return true;
  if (roleAtLeast(subject.role, "ADMIN")) return true;
  return resource.createdByMemberId === subject.memberId;
}

/** Lista de permisos efectivos de un miembro (lo que viaja en `households.get`). */
export function effectivePermissions(
  index: ReadonlyMap<string, PermissionDef>,
  subject: PermissionSubject,
): string[] {
  return [...index.keys()].filter((key) => evaluatePermission(index, subject, key)).sort();
}
