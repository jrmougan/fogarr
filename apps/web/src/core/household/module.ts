import type { ComponentType } from "react";
import { barModules, navigationFor, validateDescriptors, type ModuleDescriptor, type ModuleId } from "@fogarr/core/kernel";
import { LOCALES } from "@fogarr/core/i18n";
import type { LocaleLoaders } from "@/core/i18n";
import type { FileRouteTypes } from "@/routeTree.gen";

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
 * Ruta de la web de cada módulo: el destino de su entrada `primary`. Está tipada contra el
 * árbol de rutas generado: si un módulo no tiene su carpeta en
 * `src/routes/_app/h/$householdId/`, esto no compila.
 */
export const MODULE_ROUTES = {
  expenses: "/h/$householdId/expenses",
  lists: "/h/$householdId/lists",
  pets: "/h/$householdId/pets",
  vehicles: "/h/$householdId/vehicles",
  maintenance: "/h/$householdId/maintenance",
} as const satisfies Record<ModuleId, HouseholdRoute>;

/** Rutas de la web que cuelgan de un hogar (las únicas a las que puede llevar la navegación). */
export type HouseholdRoute = Extract<FileRouteTypes["to"], `/h/$householdId/${string}`>;

/**
 * Ruta de la web de cada entrada `secondary`, por su `id` del descriptor. Una entrada sin
 * ruta aquí NO se pinta: su pantalla todavía no existe en la web y un enlace a «no
 * encontrado» sería peor que no tenerlo. Cada módulo añade su línea cuando crea la ruta.
 */
export const SECONDARY_ROUTES: Readonly<Record<string, HouseholdRoute>> = {
  "expenses.balances": "/h/$householdId/expenses/balances",
  "expenses.budgets": "/h/$householdId/expenses/budgets",
  "expenses.recurring": "/h/$householdId/expenses/recurring",
  "expenses.categories": "/h/$householdId/expenses/categories",
  "expenses.settings": "/h/$householdId/expenses/settings",
  "pets.care": "/h/$householdId/pets/care",
  "pets.supplies": "/h/$householdId/pets/supplies",
  "pets.insurance": "/h/$householdId/pets/insurance",
  "pets.settings": "/h/$householdId/pets/settings",
  "vehicles.settings": "/h/$householdId/vehicles/settings",
  "maintenance.assets": "/h/$householdId/maintenance/assets",
  "maintenance.tasks": "/h/$householdId/maintenance/tasks",
  "maintenance.chores": "/h/$householdId/maintenance/chores",
  "maintenance.issues": "/h/$householdId/maintenance/issues",
  "maintenance.contracts": "/h/$householdId/maintenance/contracts",
};

/** Destino de una acción del botón «+». */
export interface QuickActionTarget {
  to: HouseholdRoute;
  search?: Readonly<Record<string, string | number>>;
}

/**
 * Pantalla de la web de cada acción rápida (RF-NUC-66), por su `id` del descriptor; es la de su
 * `href`. Como en `SECONDARY_ROUTES`, una acción sin destino aquí no se pinta.
 */
export const QUICK_ACTION_ROUTES: Readonly<Record<string, QuickActionTarget>> = {
  "expenses.newExpense": { to: "/h/$householdId/expenses/new" },
  "expenses.scanReceipt": { to: "/h/$householdId/expenses/new", search: { scan: 1 } },
  "lists.addItem": { to: "/h/$householdId/lists/add" },
  "vehicles.newRefuel": { to: "/h/$householdId/vehicles/refuel" },
  "maintenance.newTask": { to: "/h/$householdId/maintenance/tasks/new" },
};

/** Página de ajustes de cada módulo que los tiene (RF-NUC-59): la de `settings.href`. */
export const MODULE_SETTINGS_ROUTES: Readonly<Record<string, HouseholdRoute>> = {
  expenses: "/h/$householdId/expenses/settings",
  pets: "/h/$householdId/pets/settings",
  vehicles: "/h/$householdId/vehicles/settings",
  maintenance: "/h/$householdId/maintenance/settings",
};

export interface ModuleNavItem {
  /** `id` de la entrada en el descriptor, p. ej. "vehicles.list". */
  id: string;
  moduleId: ModuleId;
  to: HouseholdRoute;
  labelKey: string;
  icon: string;
  placement: "primary" | "secondary";
  permission: string | undefined;
}

/**
 * Navegación del hogar, generada desde los descriptores (RF-NUC-62): las entradas para el
 * cliente "web", por `order`. Las `primary` llevan a la ruta de su módulo; las `secondary`
 * solo salen si su pantalla existe (`routes`, por defecto `SECONDARY_ROUTES`).
 */
export function moduleNavigation(
  descriptors: readonly ModuleDescriptor[],
  routes: Readonly<Record<string, HouseholdRoute>> = SECONDARY_ROUTES,
): ModuleNavItem[] {
  return navigationFor(descriptors, "web").flatMap((entry) => {
    const to = entry.placement === "primary" ? MODULE_ROUTES[entry.moduleId] : routes[entry.id];
    if (!to) return [];
    return [{ id: entry.id, moduleId: entry.moduleId, to, labelKey: entry.labelKey, icon: entry.icon, placement: entry.placement, permission: entry.permission }];
  });
}

/** Un módulo dentro de «Más», con todos sus apartados. */
export interface MoreGroup {
  moduleId: ModuleId;
  /** Su entrada principal; `null` si ya está en la barra inferior o el miembro no la ve. */
  link: ModuleNavItem | null;
  sections: ModuleNavItem[];
}

export interface NavigationLayout {
  /** Escritorio (≥ 1024 px): barra lateral con los módulos y los apartados del que está abierto. */
  sidebar: ModuleNavItem[];
  /** Móvil: módulos de la barra inferior, entre «Inicio» y «Más». */
  bar: ModuleNavItem[];
  /** Móvil: la hoja «Más», con el resto de módulos y los apartados de todos, agrupados por módulo. */
  more: MoreGroup[];
}

/**
 * Reparte las entradas YA filtradas (`visibleNavigation`) entre la barra lateral, la barra
 * inferior y «Más» (RF-NUC-62): en la barra caben `MAX_BAR_MODULES` módulos, los que haya elegido
 * el miembro (`chosen`, RF-NUC-65) o los primeros; el resto va a «Más». Las entradas secundarias
 * nunca van en la barra: «Más» las lleva todas, bajo su módulo, y la barra lateral solo las del
 * módulo abierto (`openModule`); si el miembro no ve la principal de su módulo, también salen
 * siempre en la lateral, porque no habría otra forma de llegar a ellas.
 */
export function navigationLayout(items: readonly ModuleNavItem[], { chosen = null, openModule = null }: { chosen?: readonly string[] | null | undefined; openModule?: ModuleId | null } = {}): NavigationLayout {
  const primary = items.filter((item) => item.placement === "primary");
  const bar = barModules(primary.map((item) => item.moduleId), chosen).flatMap((id) => primary.filter((item) => item.moduleId === id));
  const reachable = new Set(primary.map((item) => item.moduleId));
  const sidebar = items.filter((item) => item.placement === "primary" || item.moduleId === openModule || !reachable.has(item.moduleId));
  const more = [...new Set(items.map((item) => item.moduleId))]
    .map((moduleId) => ({
      moduleId,
      link: primary.find((item) => item.moduleId === moduleId && !bar.includes(item)) ?? null,
      sections: items.filter((item) => item.moduleId === moduleId && item.placement === "secondary"),
    }))
    .filter((group) => group.link || group.sections.length > 0);
  return { sidebar, bar, more };
}

/**
 * Entrada de la navegación en la que se está: la de ruta más larga que contiene a `pathname`
 * (en `/expenses/balances`, «Saldos» y no «Gastos»). `null` fuera de los módulos.
 */
export function currentNavItem(items: readonly ModuleNavItem[], householdId: string, pathname: string): ModuleNavItem | null {
  let current: ModuleNavItem | null = null;
  for (const item of items) {
    const href = item.to.replace("$householdId", householdId);
    if (pathname !== href && !pathname.startsWith(`${href}/`)) continue;
    if (!current || item.to.length > current.to.length) current = item;
  }
  return current;
}
