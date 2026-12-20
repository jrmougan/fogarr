import { MODULE_IDS, type ModuleId } from "./entity-ref";
import type { ModuleDescriptor } from "./module";
import type { HouseholdStatus, HouseholdType } from "./roles";

/**
 * Política por tipo de hogar (03-tenancy-y-seguridad.md, apartado 2). Fuente única:
 * la usa el servidor para decidir y los clientes para ocultar opciones.
 * TODO(core): portar el resto de `space-policy.ts` de killbill con sus tests.
 */
export interface HouseholdPolicy {
  /** Tope fijo de miembros activos; `null` = el de la instancia (FOGARR_MAX_MEMBERS). */
  maxActiveMembers: number | null;
  allowedModules: readonly ModuleId[];
  allowsInvites: boolean;
  allowsGuests: boolean;
  allowsManagedMembers: boolean;
  allowsBudgetsAndRecurring: boolean;
  isDeletable: boolean;
}

const EXPENSES_AND_LISTS: readonly ModuleId[] = ["expenses", "lists"];
/** Mascotas se puede activar fuera de `HOME`, pero nace desactivado (RF-NUC-60). */
const EXPENSES_LISTS_AND_PETS: readonly ModuleId[] = ["expenses", "lists", "pets"];

const POLICIES: Record<HouseholdType, HouseholdPolicy> = {
  PERSONAL: {
    maxActiveMembers: 1,
    allowedModules: EXPENSES_LISTS_AND_PETS,
    allowsInvites: false,
    allowsGuests: false,
    allowsManagedMembers: false,
    allowsBudgetsAndRecurring: true,
    isDeletable: false,
  },
  HOME: {
    maxActiveMembers: null,
    allowedModules: MODULE_IDS,
    allowsInvites: true,
    allowsGuests: false,
    allowsManagedMembers: true,
    allowsBudgetsAndRecurring: true,
    isDeletable: true,
  },
  GROUP: {
    maxActiveMembers: null,
    allowedModules: EXPENSES_LISTS_AND_PETS,
    allowsInvites: true,
    allowsGuests: false,
    allowsManagedMembers: true,
    allowsBudgetsAndRecurring: true,
    isDeletable: true,
  },
  EPHEMERAL: {
    maxActiveMembers: null,
    allowedModules: EXPENSES_AND_LISTS,
    allowsInvites: true,
    allowsGuests: true,
    allowsManagedMembers: true,
    allowsBudgetsAndRecurring: false,
    isDeletable: true,
  },
};

export function householdPolicy(type: HouseholdType): HouseholdPolicy {
  return POLICIES[type];
}

/** Un módulo puede activarse si lo permiten la política del tipo y su descriptor. */
export function isModuleAllowed(descriptor: ModuleDescriptor, type: HouseholdType): boolean {
  return (
    householdPolicy(type).allowedModules.includes(descriptor.id) &&
    descriptor.allowedHouseholdTypes.includes(type)
  );
}

/** Módulos que se activan al crear un hogar del tipo dado. */
export function defaultEnabledModules(
  descriptors: readonly ModuleDescriptor[],
  type: HouseholdType,
): ModuleId[] {
  return descriptors
    .filter((descriptor) => isModuleAllowed(descriptor, type))
    .filter((descriptor) => descriptor.defaultEnabled[type] === true)
    .map((descriptor) => descriptor.id);
}

/** Único cambio de tipo permitido: GROUP → HOME. */
export function canChangeType(from: HouseholdType, to: HouseholdType): boolean {
  return from === "GROUP" && to === "HOME";
}

/** `ARCHIVED` es de solo lectura para todos los módulos. */
export function isHouseholdWritable(status: HouseholdStatus): boolean {
  return status !== "ARCHIVED";
}

/**
 * Ciclo de vida de un hogar (docs/spec/01-nucleo.md, RF-NUC-25): `ACTIVE → SETTLING →
 * ARCHIVED`, reabrible. Cualquier otra transición, y la identidad, no es válida.
 */
const STATUS_TRANSITIONS: Record<HouseholdStatus, readonly HouseholdStatus[]> = {
  ACTIVE: ["SETTLING", "ARCHIVED"],
  SETTLING: ["ACTIVE", "ARCHIVED"],
  ARCHIVED: ["ACTIVE"],
};

export function canTransitionStatus(from: HouseholdStatus, to: HouseholdStatus): boolean {
  return STATUS_TRANSITIONS[from].includes(to);
}

/** Tipos que un usuario puede elegir al crear un hogar. `PERSONAL` solo nace con la cuenta. */
export const CREATABLE_HOUSEHOLD_TYPES = ["HOME", "GROUP", "EPHEMERAL"] as const;
export type CreatableHouseholdType = (typeof CREATABLE_HOUSEHOLD_TYPES)[number];

/**
 * Módulos con los que nace un hogar (RF-NUC-60): los de `defaultEnabled[type]` que además
 * admite el tipo y no están retirados en la instancia (`FOGARR_DISABLED_MODULES`).
 */
export function initialModules(
  descriptors: readonly ModuleDescriptor[],
  type: HouseholdType,
  disabledModules: readonly ModuleId[],
): ModuleId[] {
  return defaultEnabledModules(descriptors, type).filter((id) => !disabledModules.includes(id));
}
