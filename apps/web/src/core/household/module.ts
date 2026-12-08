import type { ComponentType } from "react";
import { navigationFor, validateDescriptors, type ModuleDescriptor, type ModuleId } from "@fogarr/core/kernel";
import { LOCALES } from "@fogarr/core/i18n";
import type { LocaleLoaders } from "@/core/i18n";

export interface WidgetProps {
  householdId: string;
  /** Identificador declarado en `descriptor.dashboard`, p. ej. "vehicles.upcoming". */
  widgetId: string;
  title: string;
}

/**
 * Manifiesto web de un módulo (02-arquitectura-modular.md, apartado 3.3). Las páginas NO
 * se registran: las montan los ficheros finos de `src/routes`.
 */
export interface WebModuleManifest {
  descriptor: ModuleDescriptor;
  /** Componentes de los widgets declarados en `descriptor.dashboard` (carga perezosa). */
  widgets: Record<string, () => Promise<ComponentType<WidgetProps>>>;
  /** Textos del módulo por idioma (`@fogarr/module-<id>/i18n/<idioma>.json`). */
  messages: LocaleLoaders;
}

export interface WebRegistry {
  manifests: readonly WebModuleManifest[];
  descriptors: readonly ModuleDescriptor[];
  has(id: string): boolean;
  get(id: ModuleId): WebModuleManifest | undefined;
}

/** Widgets del panel que un descriptor declara para la web. */
export function webWidgetIds(descriptor: ModuleDescriptor): string[] {
  return (descriptor.dashboard ?? [])
    .filter((widget) => !widget.clients || widget.clients.includes("web"))
    .map((widget) => widget.id);
}

/** Problemas de un conjunto de manifiestos web (lista vacía si es válido). */
export function validateWebManifests(manifests: readonly WebModuleManifest[]): string[] {
  const problems = validateDescriptors(manifests.map((manifest) => manifest.descriptor));
  for (const manifest of manifests) {
    const { id } = manifest.descriptor;
    const declared = webWidgetIds(manifest.descriptor);
    for (const widgetId of declared) {
      if (!manifest.widgets[widgetId]) problems.push(`${id}: falta el componente del widget ${widgetId}`);
    }
    for (const widgetId of Object.keys(manifest.widgets)) {
      if (!declared.includes(widgetId)) problems.push(`${id}: widget no declarado en el descriptor: ${widgetId}`);
    }
    for (const locale of LOCALES) {
      if (!manifest.messages[locale]) problems.push(`${id}: faltan los mensajes del idioma ${locale}`);
    }
  }
  return problems;
}

/** Registro de módulos de la web. Lo crea `src/modules/registry.ts`, el único que importa manifiestos. */
export function defineWebRegistry(manifests: readonly WebModuleManifest[]): WebRegistry {
  const problems = validateWebManifests(manifests);
  if (problems.length > 0) throw new Error(`Registro de módulos no válido:\n- ${problems.join("\n- ")}`);
  const byId = new Map<string, WebModuleManifest>(manifests.map((manifest) => [manifest.descriptor.id, manifest]));
  return {
    manifests,
    descriptors: manifests.map((manifest) => manifest.descriptor),
    has: (id) => byId.has(id),
    get: (id) => byId.get(id),
  };
}

/**
 * Ruta de la web de cada módulo. Está tipada contra el árbol de rutas generado: si un
 * módulo no tiene su carpeta en `src/routes/_app/h/$householdId/`, esto no compila.
 */
export const MODULE_ROUTES = {
  expenses: "/h/$householdId/expenses",
  lists: "/h/$householdId/lists",
  pets: "/h/$householdId/pets",
  vehicles: "/h/$householdId/vehicles",
  maintenance: "/h/$householdId/maintenance",
} as const satisfies Record<ModuleId, string>;

export interface ModuleNavItem {
  moduleId: ModuleId;
  to: (typeof MODULE_ROUTES)[ModuleId];
  labelKey: string;
  icon: string;
  permission: string | undefined;
}

/**
 * Navegación del hogar, generada desde los descriptores: la entrada `primary` de cada
 * módulo para el cliente "web", por orden.
 * TODO(core/household): entradas `secondary` cuando existan sus pantallas.
 */
export function moduleNavigation(descriptors: readonly ModuleDescriptor[]): ModuleNavItem[] {
  return navigationFor(descriptors, "web", "primary").map((entry) => ({
    moduleId: entry.moduleId,
    to: MODULE_ROUTES[entry.moduleId],
    labelKey: entry.labelKey,
    icon: entry.icon,
    permission: entry.permission,
  }));
}
