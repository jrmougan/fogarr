import type { HouseholdDetail, HouseholdModule, Page } from "@fogarr/core/contract";
import {
  buildPermissionIndex,
  effectivePermissions,
  isModuleAllowed,
  type ModuleDescriptor,
  type ModuleId,
} from "@fogarr/core/kernel";
import type { HouseholdContext } from "@/core/kernel";
import { enabledModulesOf, permissionSubjectOf, type HouseholdContextSource } from "./context";

export interface ModuleListingOptions {
  descriptors: readonly ModuleDescriptor[];
  disabledModules: readonly ModuleId[];
  /** Traduce una clave i18n al idioma del destinatario (el servidor compone el texto). */
  translate: (key: string) => string;
}

/**
 * Módulos del hogar con `name` e `icon` ya resueltos: los clientes los cruzan con sus
 * descriptores y abren en la web los que no conocen. No se listan los módulos retirados
 * en toda la instancia.
 */
export function listHouseholdModules(
  ctx: HouseholdContext,
  source: HouseholdContextSource,
  options: ModuleListingOptions,
): Page<HouseholdModule> {
  const enabled = enabledModulesOf(source, options.descriptors, options.disabledModules);
  const items = options.descriptors
    .filter((descriptor) => !options.disabledModules.includes(descriptor.id))
    .map((descriptor) => ({
      id: descriptor.id,
      enabled: enabled.has(descriptor.id),
      allowed: isModuleAllowed(descriptor, ctx.household.type),
      name: options.translate(descriptor.nameKey),
      icon: descriptor.icon,
      version: descriptor.version,
    }));
  return { items, nextCursor: null };
}

/** Hogar, miembro actual, módulos y permisos efectivos (`contract.core.households.get`). */
export function getHouseholdDetail(
  ctx: HouseholdContext,
  source: HouseholdContextSource,
  options: ModuleListingOptions,
): HouseholdDetail {
  const subject = permissionSubjectOf(source, options.descriptors, options.disabledModules);
  return {
    id: ctx.household.id,
    name: ctx.household.name,
    type: ctx.household.type,
    status: ctx.household.status,
    timezone: ctx.household.timezone,
    currency: ctx.household.currency,
    locale: ctx.household.locale,
    member: { id: ctx.member.id, displayName: ctx.member.displayName, role: ctx.member.role },
    modules: listHouseholdModules(ctx, source, options).items,
    permissions: effectivePermissions(buildPermissionIndex(options.descriptors), subject),
  };
}

// TODO(core/households): alta de hogares (filas de `core_household_module` según
// `defaultEnabledModules`), miembros, invitaciones, `getMembers`, `assertMembersBelong`,
// `isModuleEnabled` con caché por petición y `PUT …/modules/{moduleId}`.
