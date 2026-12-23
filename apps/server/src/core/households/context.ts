import { isLocale, DEFAULT_LOCALE } from "@fogarr/core/i18n";
import {
  NotFoundError,
  isModuleId,
  type HouseholdStatus,
  type HouseholdType,
  type MemberRole,
  type ModuleAccess,
  type ModuleDescriptor,
  type ModuleId,
  type PermissionSubject,
} from "@fogarr/core/kernel";
import { tenantDb, type TenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { isReadOnlyActor, type Actor, type HouseholdContext } from "@/core/kernel";
import { createCan, createDenial, createPermissionIndex } from "@/core/permissions";

/** Filas ya leídas de la base de datos con las que se construye el contexto. */
export interface HouseholdContextSource {
  household: {
    id: string;
    name: string;
    type: HouseholdType;
    status: HouseholdStatus;
    timezone: string;
    currency: string;
    locale: string;
    icon: string | null;
  };
  member: { id: string; displayName: string; role: MemberRole; userId: string | null };
  /** Filas de `core_household_module`. */
  modules: ReadonlyArray<{ moduleId: string; enabled: boolean }>;
  /** Filas de `core_member_module_access` del miembro. */
  moduleAccess: ReadonlyArray<{ moduleId: string; access: ModuleAccess }>;
}

export interface BuildContextOptions {
  actor: Actor;
  db: TenantDb;
  now: Date;
  descriptors: readonly ModuleDescriptor[];
  /** Módulos retirados para toda la instancia (`FOGARR_DISABLED_MODULES`). */
  disabledModules: readonly ModuleId[];
}

/** Módulos activos del hogar: activados en el hogar, conocidos y no retirados en la instancia. */
export function enabledModulesOf(
  source: Pick<HouseholdContextSource, "modules">,
  descriptors: readonly ModuleDescriptor[],
  disabledModules: readonly ModuleId[],
): Set<ModuleId> {
  const known = new Set(descriptors.map((descriptor) => descriptor.id));
  const enabled = new Set<ModuleId>();
  for (const row of source.modules) {
    if (!row.enabled || !isModuleId(row.moduleId)) continue;
    if (known.has(row.moduleId) && !disabledModules.includes(row.moduleId)) enabled.add(row.moduleId);
  }
  return enabled;
}

export function permissionSubjectOf(
  source: HouseholdContextSource,
  descriptors: readonly ModuleDescriptor[],
  disabledModules: readonly ModuleId[],
  actor: Actor,
): PermissionSubject {
  const moduleAccess: Partial<Record<ModuleId, ModuleAccess>> = {};
  for (const row of source.moduleAccess) {
    if (isModuleId(row.moduleId)) moduleAccess[row.moduleId] = row.access;
  }
  return {
    role: source.member.role,
    householdStatus: source.household.status,
    enabledModules: enabledModulesOf(source, descriptors, disabledModules),
    moduleAccess,
    readOnly: isReadOnlyActor(actor),
  };
}

/** Construye el `HouseholdContext` a partir de filas ya leídas. Función pura (probada sin BD). */
export function buildHouseholdContext(source: HouseholdContextSource, options: BuildContextOptions): HouseholdContext {
  const subject = permissionSubjectOf(source, options.descriptors, options.disabledModules, options.actor);
  const index = createPermissionIndex(options.descriptors);
  return {
    householdId: source.household.id,
    household: {
      ...source.household,
      locale: isLocale(source.household.locale) ? source.household.locale : DEFAULT_LOCALE,
    },
    member: source.member,
    actor: options.actor,
    can: createCan(index, subject),
    denial: createDenial(index, subject),
    canAccessModule: (moduleId) => subject.enabledModules.has(moduleId) && subject.moduleAccess?.[moduleId] !== "NONE",
    db: options.db,
    now: options.now,
  };
}

/** Contexto y datos con los que se construyó (módulos y accesos), para los servicios del núcleo. */
export interface LoadedHouseholdContext {
  ctx: HouseholdContext;
  source: HouseholdContextSource;
}

/**
 * Resolución ÚNICA del contexto de hogar (03-tenancy-y-seguridad.md, apartado 4): lee de
 * la BD, en cada petición, la fila de `core_member` con `status = ACTIVE` del actor en ESE hogar.
 * Si el usuario no es miembro (o el hogar no existe) responde 404, no 403, para no
 * revelar que el hogar existe. Con una clave de API el miembro es el del USUARIO de la clave:
 * nunca tiene más permisos que él, y deja de entrar en cuanto él sale o cambia de rol.
 */
export async function loadHouseholdContext(
  actor: Actor,
  householdId: string,
  options: Pick<BuildContextOptions, "descriptors" | "disabledModules"> & { now?: Date },
): Promise<LoadedHouseholdContext> {
  if (!actor.userId) throw new NotFoundError("Hogar no encontrado");
  // Una clave de API limitada a un hogar no ve ningún otro: el mismo 404 que un hogar ajeno
  // o inexistente, antes de consultar nada (docs/spec/01-nucleo.md, RF-NUC-142).
  if (actor.apiKey && actor.apiKey.householdId !== null && actor.apiKey.householdId !== householdId) throw new NotFoundError("Hogar no encontrado");
  // Único punto en el que se lee un hogar con el Kysely SIN acotar: todavía no hay contexto.
  // Los tres filtros llevan `householdId` a mano y se revisan en cada cambio.
  const root = getRootDb();
  const row = await root
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .where("m.householdId", "=", householdId)
    .where("m.userId", "=", actor.userId)
    .where("m.status", "=", "ACTIVE")
    // A la espera de borrarse está cerrado para todos, también para quien puede recuperarlo (RF-NUC-28).
    .where("h.removalDueAt", "is", null)
    .select([
      "m.id as memberId",
      "m.displayName",
      "m.role",
      "m.userId",
      "h.id",
      "h.name",
      "h.type",
      "h.status",
      "h.timezone",
      "h.currency",
      "h.locale",
      "h.icon",
    ])
    .executeTakeFirst();
  if (!row) throw new NotFoundError("Hogar no encontrado");

  const [modules, moduleAccess] = await Promise.all([
    root.selectFrom("core_household_module").where("householdId", "=", householdId).select(["moduleId", "enabled"]).execute(),
    root
      .selectFrom("core_member_module_access")
      .where("householdId", "=", householdId)
      .where("memberId", "=", row.memberId)
      .select(["moduleId", "access"])
      .execute(),
  ]);

  const source: HouseholdContextSource = {
    household: {
      id: row.id,
      name: row.name,
      type: row.type,
      status: row.status,
      timezone: row.timezone,
      currency: row.currency,
      locale: row.locale,
      icon: row.icon,
    },
    member: { id: row.memberId, displayName: row.displayName, role: row.role, userId: row.userId },
    modules,
    moduleAccess,
  };
  const ctx = buildHouseholdContext(source, {
    actor,
    db: tenantDb(root, householdId),
    now: options.now ?? new Date(),
    descriptors: options.descriptors,
    disabledModules: options.disabledModules,
  });
  return { ctx, source };
}
