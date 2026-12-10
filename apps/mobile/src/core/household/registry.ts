import type { ComponentType } from "react";
import { navigationFor, validateDescriptors, type ModuleDescriptor, type ModuleId, type NavEntry } from "@fogarr/core/kernel";
import type { PurposeHandler, SentHandler } from "@/core/outbox";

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
  /**
   * Escrituras del módulo que pasan por la cola (`@/core/outbox`): qué hacer cuando el servidor
   * confirma una (dar por bueno el cambio optimista en la caché sin esperar a volver a leer).
   */
  outbox?: {
    onSent?: SentHandler;
    /**
     * Destinos de subida del módulo: qué hacer con un adjunto cuando el servidor lo confirma
     * (`expenses.receipt`: vincularlo al gasto). La clave empieza por el id del módulo.
     */
    purposes?: Readonly<Record<string, PurposeHandler>>;
  };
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

/** Lo que la carcasa necesita de `households.get` para decidir qué enseña. */
export interface HouseholdAccess {
  modules: ReadonlyArray<{ id: string; enabled: boolean; name: string; icon: string }>;
  permissions: readonly string[];
}

/**
 * Pestañas que se ven en un hogar: módulo ACTIVO en ese hogar y permiso de la entrada (si
 * la declara). Sin datos del hogar todavía, ninguna. Solo oculta: la autorización real la
 * hace el servidor en cada petición.
 */
export function visibleModuleTabs(tabs: readonly ModuleTab[], household: HouseholdAccess | null): ModuleTab[] {
  if (!household) return [];
  const enabled = new Set(household.modules.filter((module) => module.enabled).map((module) => module.id));
  const permissions = new Set(household.permissions);
  return tabs.filter((tab) => enabled.has(tab.moduleId) && (!tab.permission || permissions.has(tab.permission)));
}

/**
 * Módulos activos en el hogar que ESTA versión de la aplicación no tiene (un módulo nuevo
 * del servidor, o uno sin pantallas nativas): se abren en la web (RF-NUC-159). El nombre y
 * el icono vienen del servidor, ya traducidos.
 */
export function webOnlyModules(registry: MobileRegistry, household: HouseholdAccess | null): HouseholdAccess["modules"][number][] {
  if (!household) return [];
  return household.modules.filter((module) => module.enabled && module.id !== "core" && !registry.has(module.id));
}

/** Clave i18n del título de un widget: `expenses.balance` → `expenses.widget.balance`. */
export function widgetTitleKey(moduleId: string, widgetId: string): string {
  return `${moduleId}.widget.${widgetId.slice(moduleId.length + 1)}`;
}

/** Widgets del panel de los módulos activos en el hogar, por orden. */
export function dashboardWidgets(registry: MobileRegistry, household: HouseholdAccess | null) {
  if (!household) return [];
  const enabled = new Set(household.modules.filter((module) => module.enabled).map((module) => module.id));
  return registry.manifests
    .filter((manifest) => enabled.has(manifest.descriptor.id))
    .flatMap((manifest) =>
      (manifest.descriptor.dashboard ?? [])
        .filter((widget) => !widget.clients || widget.clients.includes("app"))
        .map((widget) => ({ widget, manifest })),
    )
    .sort((a, b) => a.widget.order - b.widget.order);
}

/** Destinos de subida de todos los módulos, en uno. */
export function outboxPurposes(registry: MobileRegistry): Readonly<Record<string, PurposeHandler>> {
  const purposes: Record<string, PurposeHandler> = {};
  for (const manifest of registry.manifests) {
    for (const [key, handler] of Object.entries(manifest.outbox?.purposes ?? {})) {
      if (key.startsWith(`${manifest.descriptor.id}.`)) purposes[key] = handler;
    }
  }
  return purposes;
}

/** Manejadores «escritura confirmada» de todos los módulos, en uno (cada uno mira sus procedimientos). */
export function outboxSentHandler(registry: MobileRegistry): SentHandler | undefined {
  const handlers = registry.manifests.flatMap((manifest) => (manifest.outbox?.onSent ? [manifest.outbox.onSent] : []));
  if (handlers.length === 0) return undefined;
  return (context) => {
    for (const handler of handlers) {
      try {
        handler(context);
      } catch {
        // Un módulo que falla al pintar no impide que los demás lo hagan.
      }
    }
  };
}
