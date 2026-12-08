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
import type { Actor, HouseholdContext } from "@/core/kernel";
import { createCan, createPermissionIndex } from "@/core/permissions";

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
  };
}

/** Construye el `HouseholdContext` a partir de filas ya leídas. Función pura (probada sin BD). */
export function buildHouseholdContext(source: HouseholdContextSource, options: BuildContextOptions): HouseholdContext {
  const subject = permissionSubjectOf(source, options.descriptors, options.disabledModules);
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
 * la BD, en cada petición, la fila `Member` con `status = ACTIVE` del actor en ESE hogar.
 * Si el usuario no es miembro (o el hogar no existe) responde 404, no 403, para no
 * revelar que el hogar existe.
 */
export async function loadHouseholdContext(
  actor: Actor,
  householdId: string,
  options: Pick<BuildContextOptions, "descriptors" | "disabledModules"> & { now?: Date },
): Promise<LoadedHouseholdContext> {
  if (!actor.userId) throw new NotFoundError("Hogar no encontrado");
  const root = getRootDb();
  const member = await root.member.findFirst({
    where: { householdId, userId: actor.userId, status: "ACTIVE" },
    include: { household: { include: { modules: true } }, moduleAccess: true },
  });
  if (!member) throw new NotFoundError("Hogar no encontrado");

  const source: HouseholdContextSource = {
    household: member.household,
    member: { id: member.id, displayName: member.displayName, role: member.role, userId: member.userId },
    modules: member.household.modules,
    moduleAccess: member.moduleAccess,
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
