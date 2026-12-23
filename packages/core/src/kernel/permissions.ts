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
  // Editar y borrar: por debajo de ADMIN, además, solo los propios o asignados. No cabe en
  // `ownOnly` (que es «creados por mí»): lo comprueba `@/core/reminders`.
  { key: "core.reminder.delete", labelKey: "core.perm.reminderDelete", minRole: "MEMBER" },
  { key: "core.activity.read", labelKey: "core.perm.activityRead", minRole: "LIMITED" },
  { key: "core.calendar.read", labelKey: "core.perm.calendarRead", minRole: "LIMITED" },
  // Buscar solo enseña lo que el miembro ya puede abrir (RF-NUC-122).
  { key: "core.search.use", labelKey: "core.perm.searchUse", minRole: "LIMITED" },
  // «Ver y marcar mis notificaciones»: la bandeja es propia; marcar como leída va con la
  // misma clave (acaba en `read`, así que vale también con el hogar archivado).
  // Agenda de contactos (RF-NUC-165) y archivador (RF-NUC-76). Borrar: por debajo de ADMIN,
  // solo lo creado por uno mismo.
  { key: "core.contact.read", labelKey: "core.perm.contactRead", minRole: "LIMITED" },
  { key: "core.contact.create", labelKey: "core.perm.contactCreate", minRole: "MEMBER" },
  { key: "core.contact.update", labelKey: "core.perm.contactUpdate", minRole: "MEMBER" },
  { key: "core.contact.delete", labelKey: "core.perm.contactDelete", minRole: "MEMBER", ownOnly: true },
  { key: "core.document.read", labelKey: "core.perm.documentRead", minRole: "LIMITED" },
  { key: "core.document.create", labelKey: "core.perm.documentCreate", minRole: "MEMBER" },
  { key: "core.document.update", labelKey: "core.perm.documentUpdate", minRole: "MEMBER" },
  { key: "core.document.delete", labelKey: "core.perm.documentDelete", minRole: "MEMBER", ownOnly: true },
  { key: "core.notification.read", labelKey: "core.perm.notificationRead", minRole: "GUEST" },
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
  /** La petición llega con una clave de API de solo lectura (RF-NUC-141): solo valen los permisos `*.read`. */
  readOnly?: boolean;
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
 * Permisos de escritura que siguen valiendo en un hogar `ARCHIVED` (docs/spec/01-nucleo.md,
 * RF-NUC-25 y apartado 7): cambiar el estado (reabrir), borrar y exportar. Salir del hogar
 * no lleva permiso (es «propio») y lo resuelve su servicio.
 */
export const ARCHIVED_WRITE_PERMISSIONS: readonly string[] = [
  "core.household.archive",
  "core.household.delete",
  "core.household.export",
  // No escribe nada: su acción es `use`, no `read`.
  "core.search.use",
];

/**
 * Por qué se deniega un permiso. `archived` significa que el miembro SÍ tiene rol suficiente
 * y lo único que lo impide es que el hogar está archivado: la API responde entonces 409
 * `HOUSEHOLD_NOT_WRITABLE` en lugar de 403. `readOnly`: lo tendría, pero la clave de API solo lee
 * (403 `API_KEY_READ_ONLY`).
 */
export type PermissionDenial = "unknown" | "module" | "access" | "role" | "readOnly" | "archived";

/**
 * Evaluación pura de un permiso, en el orden de 02-arquitectura-modular.md, apartado 6.2:
 * (1) módulo propietario activo; (2) acceso por miembro y módulo; (3) rol del miembro >= rol
 * mínimo; (4) clave de API de solo lectura; (5) estado del hogar. Devuelve `null` si se concede. Una clave desconocida se
 * deniega siempre. El estado va el último para no decirle «hogar archivado» a quien de todos
 * modos no tendría permiso.
 *
 * `ownOnly` NO se resuelve aquí: lo comprueba `canOnResource` con el recurso concreto.
 * El estado `SETTLING` lo decide el módulo de gastos en sus servicios.
 */
export function permissionDenial(
  index: ReadonlyMap<string, PermissionDef>,
  subject: PermissionSubject,
  key: string,
): PermissionDenial | null {
  const definition = index.get(key);
  const owner = permissionOwner(key);
  if (!definition || !owner) return "unknown";

  if (owner !== "core") {
    if (!subject.enabledModules.has(owner)) return "module";
    const access = subject.moduleAccess?.[owner];
    if (access === "NONE") return "access";
    if (access === "READ" && !isReadPermission(key)) return "access";
  }
  if (!roleAtLeast(subject.role, definition.minRole)) return "role";
  if (subject.readOnly && !isReadPermission(key)) return "readOnly";
  if (subject.householdStatus === "ARCHIVED" && !isReadPermission(key) && !ARCHIVED_WRITE_PERMISSIONS.includes(key)) {
    return "archived";
  }
  return null;
}

/** Evaluación pura de `ctx.can(key)`: `true` si `permissionDenial` no encuentra motivo. */
export function evaluatePermission(
  index: ReadonlyMap<string, PermissionDef>,
  subject: PermissionSubject,
  key: string,
): boolean {
  return permissionDenial(index, subject, key) === null;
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
