import type { HouseholdStatus } from "./roles";
import type { ClientKind, ModuleDescriptor, QuickActionDef } from "./module";
import type { ModuleId } from "./entity-ref";

// Personalización de cada miembro (docs/spec/01-nucleo.md, RF-NUC-65) y acciones rápidas
// (RF-NUC-66). Puro: la web y la aplicación deciden con las mismas reglas qué enseñan.
//
// Lo guardado puede nombrar cosas que hoy no se ven (un módulo desactivado, un permiso retirado, un
// widget de otra versión): no se enseñan, pero conservan su sitio para cuando vuelvan. Y lo que no
// nombra es NUEVO: sale en su sitio de siempre.

/** Módulos que un miembro elige para su barra inferior, entre «Inicio» y «Más» (RF-NUC-62). */
export const MAX_BAR_MODULES = 3;

/** Los que admite lo guardado: los de la barra y los elegidos que hoy no se ven, que conservan su sitio. */
export const MAX_SAVED_BAR_MODULES = 20;

export interface DashboardArrangement {
  /** Ids de widget en el orden elegido. */
  order: readonly string[];
  hidden: readonly string[];
}

/** Mete cada id de `reference` que falte en `base` detrás del que lo precede en `reference` (o delante de todo). */
function insertMissing(base: readonly string[], reference: readonly string[]): string[] {
  const result = [...base];
  reference.forEach((id, index) => {
    if (result.includes(id)) return;
    // El anterior ya está dentro: o estaba en `base` o se acaba de meter.
    const previous = reference[index - 1];
    result.splice(previous === undefined ? 0 : result.indexOf(previous) + 1, 0, id);
  });
  return result;
}

/**
 * Los widgets que se pueden ver (`items`, en su orden original), en el orden del miembro y diciendo
 * cuáles tiene ocultos. Sin nada guardado, tal como vienen.
 */
export function arrangeWidgets<T extends { id: string }>(items: readonly T[], saved: DashboardArrangement | null): Array<T & { hidden: boolean }> {
  const byId = new Map(items.map((item) => [item.id, item]));
  const known = [...new Set(saved?.order ?? [])].filter((id) => byId.has(id));
  const hidden = new Set(saved?.hidden ?? []);
  return insertMissing(known, items.map((item) => item.id)).map((id) => ({ ...(byId.get(id) as T), hidden: hidden.has(id) }));
}

/**
 * Lo que hay que guardar cuando el miembro deja los widgets que VE como dice `next`: lo que tenía
 * colocado u oculto y ahora no se ve conserva su sitio y su estado.
 */
export function mergeArrangement(saved: DashboardArrangement | null, next: DashboardArrangement): { order: string[]; hidden: string[] } {
  const visible = new Set(next.order);
  return {
    order: insertMissing(next.order, [...new Set(saved?.order ?? [])]),
    hidden: [...next.hidden, ...(saved?.hidden ?? []).filter((id) => !visible.has(id) && !next.hidden.includes(id))],
  };
}

/**
 * Módulos de la barra inferior: los elegidos que se pueden ver, en su orden, y, si sobran huecos, los
 * siguientes en el orden de siempre. `available`: los módulos a la vista, por `order`.
 */
export function barModules<T extends string>(available: readonly T[], chosen: readonly string[] | null): T[] {
  const picked = [...new Set(chosen ?? [])].flatMap((id) => available.filter((module) => module === id));
  return [...picked, ...available.filter((id) => !picked.includes(id))].slice(0, MAX_BAR_MODULES);
}

/**
 * Lo que hay que guardar cuando la barra pasa a ser `next`: cada módulo elegido que ahora no se ve
 * (`available` no lo trae) sigue en el mismo hueco, para cuando vuelva.
 */
export function mergeBar(saved: readonly string[] | null, next: readonly string[], available: readonly string[]): string[] {
  const result = [...next];
  [...new Set(saved ?? [])].forEach((id, index) => {
    if (!available.includes(id) && !result.includes(id)) result.splice(index, 0, id);
  });
  return result.slice(0, MAX_SAVED_BAR_MODULES);
}

export interface QuickActionView {
  /** Módulos ACTIVOS y accesibles para el miembro. */
  modules: readonly string[];
  /** Permisos efectivos del miembro. */
  permissions: readonly string[];
  /** Estado del hogar tal como lo da la API (enumerado abierto). */
  status: string;
  /** Lo que ofrece la instancia (`meta.features`). */
  features: { ocr: boolean };
}

/** Estados del hogar en los que se ofrece una acción que no dice otra cosa. */
const DEFAULT_STATUSES: readonly HouseholdStatus[] = ["ACTIVE", "SETTLING"];

/** Acciones del botón «+» para un cliente y un miembro, por `order` (RF-NUC-66). */
export function quickActionsFor(descriptors: readonly ModuleDescriptor[], client: ClientKind, view: QuickActionView): Array<QuickActionDef & { moduleId: ModuleId }> {
  return descriptors
    .filter((descriptor) => view.modules.includes(descriptor.id))
    .flatMap((descriptor) => (descriptor.quickActions ?? []).map((action) => ({ ...action, moduleId: descriptor.id })))
    .filter((action) => !action.clients || action.clients.includes(client))
    .filter((action) => view.permissions.includes(action.permission))
    .filter((action) => (action.statuses ?? DEFAULT_STATUSES).some((status) => status === view.status))
    .filter((action) => action.feature === undefined || view.features[action.feature])
    .sort((a, b) => a.order - b.order);
}
