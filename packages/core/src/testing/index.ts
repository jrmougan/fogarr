// Factorías puras para tests de dominio y de clientes (`@fogarr/core/testing`).
import { z } from "zod";
import type { ModuleId } from "../kernel/entity-ref";
import type { ModuleDescriptor } from "../kernel/module";
import type { PermissionSubject } from "../kernel/permissions";

/** Descriptor mínimo y válido de un módulo, para tests de registros y permisos. */
export function makeDescriptor(
  id: ModuleId,
  overrides: Partial<ModuleDescriptor> = {},
): ModuleDescriptor {
  return {
    id,
    nameKey: `${id}.module.name`,
    descriptionKey: `${id}.module.description`,
    icon: "Box",
    version: 1,
    defaultEnabled: { HOME: true },
    allowedHouseholdTypes: ["HOME"],
    routes: { basePath: `/${id}`, apiBasePath: `/${id}` },
    navigation: [],
    permissions: [{ key: `${id}.item.read`, labelKey: `${id}.perm.read`, minRole: "LIMITED" }],
    entities: [],
    events: [{ name: `${id}.item.created`, schema: z.object({ id: z.string() }), audit: true }],
    offline: { level: "cache" },
    ...overrides,
  };
}

export function makePermissionSubject(overrides: Partial<PermissionSubject> = {}): PermissionSubject {
  return {
    role: "MEMBER",
    householdStatus: "ACTIVE",
    enabledModules: new Set<ModuleId>(["expenses", "lists", "pets", "vehicles", "maintenance"]),
    ...overrides,
  };
}
