import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type { ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import type { ApiQueryUtils } from "@/core/api";
import { ensureMessages } from "@/core/i18n";
import type { ModuleNavItem, WebRegistry } from "./module";

/** Identificador del hogar de muestra: existe solo en el navegador, mientras no hay autenticación. */
export const PREVIEW_HOUSEHOLD_ID = "preview";

/** Lo que la carcasa necesita saber del hogar abierto. */
export interface HouseholdView {
  id: string;
  /** `null` en el hogar de muestra: el nombre lo pone la carcasa con i18n. */
  name: string | null;
  preview: boolean;
  /** Módulos ACTIVOS en el hogar que además existen en esta web. */
  modules: readonly string[];
  /** Permisos efectivos del miembro; `null` = todos (hogar de muestra). */
  permissions: readonly string[] | null;
}

/** Contexto del enrutador: lo crea `src/router.ts` y lo reciben las guardas de las rutas. */
export interface RouterContext {
  queryClient: QueryClient;
  api: ApiQueryUtils;
  registry: WebRegistry;
}

/** Hogar de muestra: todos los módulos del registro, sin datos del servidor. */
export function previewHousehold(descriptors: readonly ModuleDescriptor[]): HouseholdView {
  return {
    id: PREVIEW_HOUSEHOLD_ID,
    name: null,
    preview: true,
    modules: descriptors.map((descriptor) => descriptor.id),
    permissions: null,
  };
}

/**
 * Carga el hogar de la URL y los textos de sus módulos activos. Uno que no existe, o al que
 * no se tiene acceso, es «no encontrado»: la web no distingue los dos casos, igual que la API.
 */
export async function loadHousehold(context: RouterContext, householdId: string): Promise<HouseholdView> {
  const household = await fetchHousehold(context, householdId);
  await ensureMessages(
    context.registry.manifests
      .filter((manifest) => household.modules.includes(manifest.descriptor.id))
      .map((manifest) => manifest.messages),
  );
  return household;
}

async function fetchHousehold(context: RouterContext, householdId: string): Promise<HouseholdView> {
  if (householdId === PREVIEW_HOUSEHOLD_ID) return previewHousehold(context.registry.descriptors);
  try {
    const detail = await context.queryClient.fetchQuery(
      context.api.core.households.get.queryOptions({ input: { householdId } }),
    );
    return {
      id: detail.id,
      name: detail.name,
      preview: false,
      modules: detail.modules.filter((module) => module.enabled && context.registry.has(module.id)).map((module) => module.id),
      permissions: detail.permissions,
    };
  } catch {
    throw notFound();
  }
}

/** Guarda de las rutas de un módulo: si no está activo en el hogar, la ruta no existe. */
export function requireModule(household: HouseholdView, moduleId: ModuleId): void {
  if (!household.modules.includes(moduleId)) throw notFound();
}

export function can(household: HouseholdView, permission: string | undefined): boolean {
  if (!permission || household.permissions === null) return true;
  return household.permissions.includes(permission);
}

/** Entradas de navegación visibles: módulo activo y permiso concedido. */
export function visibleNavigation(household: HouseholdView, items: readonly ModuleNavItem[]): ModuleNavItem[] {
  return items.filter((item) => household.modules.includes(item.moduleId) && can(household, item.permission));
}
