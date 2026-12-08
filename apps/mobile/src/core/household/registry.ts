import type { ComponentType } from "react";
import { navigationFor, validateDescriptors, type ModuleDescriptor, type ModuleId, type NavEntry } from "@fogarr/core/kernel";

export interface WidgetProps {
  householdId: string;
  /** Identificador declarado en `descriptor.dashboard`, p. ej. "vehicles.upcoming". */
  widgetId: string;
  title: string;
}

/** Tablas locales y aplicación de cambios de un módulo de nivel `replica`. TODO(mobile/sync). */
export interface ModuleReplica {
  scope: string;
  entityTypes: string[];
}

/**
 * Manifiesto de la aplicación de un módulo (02-arquitectura-modular.md, apartado 3.4).
 * Las pantallas NO se registran: las monta expo-router con ficheros finos en `src/app`.
 */
export interface MobileModuleManifest {
  descriptor: ModuleDescriptor;
  /** Componentes nativos de los widgets declarados en `descriptor.dashboard`. */
  widgets: Record<string, () => Promise<ComponentType<WidgetProps>>>;
  /** Solo módulos con `offline.level = "replica"`. */
  replica?: () => Promise<ModuleReplica>;
}

export interface MobileRegistry {
  manifests: readonly MobileModuleManifest[];
  descriptors: readonly ModuleDescriptor[];
  has(id: string): boolean;
  get(id: ModuleId): MobileModuleManifest | undefined;
}

/** Problemas de un conjunto de manifiestos de la aplicación (lista vacía si es válido). */
export function validateMobileManifests(manifests: readonly MobileModuleManifest[]): string[] {
  const problems = validateDescriptors(manifests.map((manifest) => manifest.descriptor));
  for (const manifest of manifests) {
    const { id, dashboard = [] } = manifest.descriptor;
    const declared = dashboard.filter((widget) => !widget.clients || widget.clients.includes("app")).map((widget) => widget.id);
    for (const widgetId of declared) {
      if (!manifest.widgets[widgetId]) problems.push(`${id}: falta el componente del widget ${widgetId}`);
    }
    for (const widgetId of Object.keys(manifest.widgets)) {
      if (!declared.includes(widgetId)) problems.push(`${id}: widget no declarado en el descriptor: ${widgetId}`);
    }
  }
  return problems;
}

/**
 * Registro de módulos de la aplicación: los que YA tienen pantallas nativas. Un módulo
 * que no esté aquí se lista en «Más» con el nombre que da el servidor y se abre en la web.
 */
export function defineMobileRegistry(manifests: readonly MobileModuleManifest[]): MobileRegistry {
  const problems = validateMobileManifests(manifests);
  if (problems.length > 0) throw new Error(`Registro de módulos no válido:\n- ${problems.join("\n- ")}`);
  const byId = new Map<string, MobileModuleManifest>(manifests.map((manifest) => [manifest.descriptor.id, manifest]));
  return {
    manifests,
    descriptors: manifests.map((manifest) => manifest.descriptor),
    has: (id) => byId.has(id),
    get: (id) => byId.get(id),
  };
}

export interface ModuleTab {
  moduleId: ModuleId;
  /** Nombre de la ruta de expo-router dentro de `h/[householdId]`, p. ej. "expenses/index". */
  routeName: string;
  labelKey: string;
  icon: string;
  permission: NavEntry["permission"];
}

/**
 * Pestañas de la carcasa del hogar, generadas desde los descriptores del registro:
 * la entrada `primary` de cada módulo para el cliente "app", por orden.
 */
export function moduleTabs(registry: MobileRegistry): ModuleTab[] {
  return navigationFor(registry.descriptors, "app", "primary").map((entry) => ({
    moduleId: entry.moduleId,
    routeName: `${entry.href.replace(/^\//, "")}/index`,
    labelKey: entry.labelKey,
    icon: entry.icon,
    permission: entry.permission,
  }));
}
