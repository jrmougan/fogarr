import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type { HouseholdDetail, MemberPreferences } from "@fogarr/core/contract";
import type { ModuleId } from "@fogarr/core/kernel";
import { errorStatus, type ApiQueryUtils } from "@/core/api";
import { ensureMessages } from "@/core/i18n";
import type { ModuleNavItem, WebRegistry } from "./module";

/** Preferencia local «último hogar» (RF-NUC-23). Solo decide qué se abre al entrar: el servidor no la lee. */
export const LAST_HOUSEHOLD_STORAGE_KEY = "fogarr_last_household";

/** Lo que la carcasa necesita saber del hogar abierto. */
export interface HouseholdView {
  id: string;
  name: string;
  /** Tipo y estado tal como los da la API (enumerados abiertos). */
  type: string;
  status: string;
  icon: string | null;
  /** Zona horaria del hogar (IANA): la de «hoy» y la de las horas de los recordatorios. */
  timezone: string;
  /** Mi miembro en este hogar. */
  member: { id: string; displayName: string; role: string };
  /** Módulos ACTIVOS en el hogar que además existen en esta web. */
  modules: readonly string[];
  /** Módulos DESACTIVADOS que esta web conoce, con su nombre ya traducido: su actividad se sigue viendo (RF-NUC-111). */
  inactiveModules?: ReadonlyArray<{ id: string; name: string }>;
  /** Permisos efectivos del miembro. Solo sirven para ocultar controles. */
  permissions: readonly string[];
  /** ¿Tengo abierta en este hogar la tarjeta «Primeros pasos» (RF-NUC-04)? */
  firstSteps?: boolean;
  /** Mi panel y mi barra inferior (RF-NUC-65); sin ellas, lo original. */
  preferences?: MemberPreferences;
}

/** Contexto del enrutador: lo crea `src/router.ts` y lo reciben las guardas de las rutas. */
export interface RouterContext {
  queryClient: QueryClient;
  api: ApiQueryUtils;
  registry: WebRegistry;
}

/** Último hogar abierto en este navegador, o `null`. */
export function lastHouseholdId(): string | null {
  try {
    return window.localStorage.getItem(LAST_HOUSEHOLD_STORAGE_KEY);
  } catch {
    return null;
  }
}

function rememberHousehold(householdId: string): void {
  try {
    window.localStorage.setItem(LAST_HOUSEHOLD_STORAGE_KEY, householdId);
  } catch {
    // Almacenamiento no disponible (modo privado estricto): `/` usará el hogar por defecto.
  }
}

/**
 * Carga el hogar de la URL y los textos de sus módulos activos, y lo recuerda como último
 * hogar. Uno que no existe, o al que no se tiene acceso, es «no encontrado»: la web no
 * distingue los dos casos, igual que la API.
 */
export async function loadHousehold(context: RouterContext, householdId: string): Promise<HouseholdView> {
  const household = await fetchHousehold(context, householdId);
  await ensureMessages(
    context.registry.manifests
      .filter((manifest) => household.modules.includes(manifest.descriptor.id))
      .map((manifest) => manifest.messages),
  );
  rememberHousehold(household.id);
  return household;
}

async function fetchHousehold(context: RouterContext, householdId: string): Promise<HouseholdView> {
  let detail;
  try {
    detail = await context.queryClient.fetchQuery(context.api.core.households.get.queryOptions({ input: { householdId } }));
  } catch (error) {
    // Solo el 404 es «no existe»; un fallo de red o un 5xx se ve como error de carga, con reintento.
    if (errorStatus(error) === 404) throw notFound();
    throw error;
  }
  return toHouseholdView(detail, (moduleId) => context.registry.has(moduleId));
}

/** La vista del hogar a partir de lo que da la API; también para un widget, que solo recibe su id. */
export function toHouseholdView(detail: HouseholdDetail, hasModule: (moduleId: string) => boolean = () => true): HouseholdView {
  return {
    id: detail.id,
    name: detail.name,
    type: detail.type,
    status: detail.status,
    icon: detail.icon ?? null,
    timezone: detail.timezone,
    member: detail.member,
    modules: detail.modules.filter((module) => module.enabled && hasModule(module.id)).map((module) => module.id),
    inactiveModules: detail.modules.filter((module) => !module.enabled && module.allowed && hasModule(module.id)).map(({ id, name }) => ({ id, name })),
    permissions: detail.permissions,
    firstSteps: detail.firstSteps ?? false,
    preferences: detail.preferences ?? { dashboard: null, bar: null },
  };
}

/** Guarda de las rutas de un módulo: si no está activo en el hogar, la ruta no existe. */
export function requireModule(household: HouseholdView, moduleId: ModuleId): void {
  if (!household.modules.includes(moduleId)) throw notFound();
}

export function can(household: HouseholdView, permission: string | undefined): boolean {
  return !permission || household.permissions.includes(permission);
}

/**
 * Guarda de una sección que exige un permiso: sin él, la URL directa es «no encontrado»
 * (RF-NUC-67). Es comodidad: quien decide de verdad es la API.
 */
export function requirePermission(household: HouseholdView, permission: string): void {
  if (!can(household, permission)) throw notFound();
}

/** Entradas de navegación visibles: módulo activo y permiso concedido. */
export function visibleNavigation(household: HouseholdView, items: readonly ModuleNavItem[]): ModuleNavItem[] {
  return items.filter((item) => household.modules.includes(item.moduleId) && can(household, item.permission));
}
