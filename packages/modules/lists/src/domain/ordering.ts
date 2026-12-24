import { aisleOrder, isSystemAisle } from "./aisles";

/**
 * Orden de listas y elementos (docs/spec/03-listas.md, RF-LIS-04, RF-LIS-05, RF-LIS-13 y
 * apartado 10, «Concurrencia»). Funciones puras: las usan el servidor (reordenar) y los
 * clientes (reordenación optimista y agrupación por pasillo).
 */

/**
 * Orden nuevo a partir del pedido (RF-LIS-04 CA2, RF-LIS-13 CA1): primero los identificadores
 * pedidos que existen (sin repetir), en ese orden; detrás, los que existen y no se pidieron,
 * conservando su orden relativo. Los desconocidos se ignoran. Así una reordenación hecha con
 * un estado desfasado no falla porque alguien haya añadido algo entretanto.
 */
export function mergeOrder(current: readonly string[], requested: readonly string[]): string[] {
  const known = new Set(current);
  const seen = new Set<string>();
  const head: string[] = [];
  for (const id of requested) {
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    head.push(id);
  }
  return [...head, ...current.filter((id) => !seen.has(id))];
}

/** Lo que hace falta para ordenar: `sortOrder` y, a igualdad, `createdAt` y después `id`. */
export interface Orderable {
  id: string;
  sortOrder: number;
  createdAt: string;
}

/**
 * Orden estable (RF-LIS-05 CA2 y apartado 10): `sortOrder` ascendente; dos altas simultáneas
 * pueden compartirlo y entonces desempatan `createdAt` y el `id`.
 */
export function compareByOrder(a: Orderable, b: Orderable): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortByOrder<T extends Orderable>(items: readonly T[]): T[] {
  return [...items].sort(compareByOrder);
}

/** Un grupo de la vista de detalle: un pasillo (o «sin pasillo»). */
export interface ItemGroup<T> {
  /** Clave de pasillo, o `null` para «Sin pasillo» (y para las listas sin pasillos). */
  aisleKey: string | null;
  items: T[];
}

export interface GroupedItems<T> {
  groups: ItemGroup<T>[];
  /** ¿Se pintan las cabeceras? Solo si hay más de un grupo o si el único tiene pasillo (RF-LIS-14 CA5). */
  showHeaders: boolean;
}

type GroupableItem = Orderable & { isChecked: boolean; aisleKey: string | null };

/**
 * Agrupa los elementos para la vista (RF-LIS-14 CA5, RF-LIS-13 CA2 y apartado 6.2): con
 * pasillos, un grupo por pasillo en el orden del vocabulario y «Sin pasillo» al final; sin
 * ellos, un único grupo. Dentro de cada grupo, los pendientes por su orden manual y después
 * los marcados (que se pintan tachados y atenuados).
 *
 * `aisles` es el vocabulario del hogar (RF-LIS-27), con su orden. Un elemento cuyo pasillo está
 * oculto, se ha borrado o no se conoce va a «Sin pasillo» sin perder su valor (CA2). Sin
 * vocabulario, vale el de sistema.
 */
export function groupItems<T extends GroupableItem>(items: readonly T[], options: { byAisle: boolean; aisles?: ReadonlyArray<{ key: string; isHidden: boolean }> | undefined }): GroupedItems<T> {
  const order = (list: T[]) => [...sortByOrder(list.filter((item) => !item.isChecked)), ...sortByOrder(list.filter((item) => item.isChecked))];
  if (!options.byAisle) return { groups: items.length === 0 ? [] : [{ aisleKey: null, items: order([...items]) }], showHeaders: false };
  const positions = options.aisles && new Map(options.aisles.flatMap((aisle, index) => (aisle.isHidden ? [] : [[aisle.key, index] as const])));
  const shownKey = (key: string | null) => (key !== null && (positions ? positions.has(key) : isSystemAisle(key)) ? key : null);
  const position = (key: string | null) => (key !== null && positions ? (positions.get(key) ?? Number.MAX_SAFE_INTEGER) : aisleOrder(key));
  const byKey = new Map<string | null, T[]>();
  for (const item of items) {
    const key = shownKey(item.aisleKey);
    const list = byKey.get(key) ?? [];
    list.push(item);
    byKey.set(key, list);
  }
  const groups = [...byKey.entries()]
    .sort(([a], [b]) => position(a) - position(b) || String(a).localeCompare(String(b)))
    .map(([aisleKey, list]) => ({ aisleKey, items: order(list) }));
  const showHeaders = groups.length > 1 || (groups.length === 1 && groups[0]?.aisleKey !== null);
  return { groups, showHeaders };
}

/** Un grupo de la vista por secciones: una sección, o `null` para «Sin sección». */
export interface SectionGroup<T> {
  sectionId: string | null;
  items: T[];
}

/**
 * Agrupa por sección (RF-LIS-24): primero lo que no tiene ninguna, después las secciones en su
 * orden, también las vacías. Una sección que no se conoce cuenta como ninguna. Dentro, como `groupItems`.
 */
export function groupItemsBySection<T extends Orderable & { isChecked: boolean; sectionId?: string | null | undefined }>(items: readonly T[], sections: ReadonlyArray<{ id: string }>): SectionGroup<T>[] {
  const known = new Set(sections.map((section) => section.id));
  const order = (list: T[]) => [...sortByOrder(list.filter((item) => !item.isChecked)), ...sortByOrder(list.filter((item) => item.isChecked))];
  const loose = items.filter((item) => !item.sectionId || !known.has(item.sectionId));
  return [
    ...(loose.length > 0 ? [{ sectionId: null, items: order(loose) }] : []),
    ...sections.map((section) => ({ sectionId: section.id, items: order(items.filter((item) => item.sectionId === section.id)) })),
  ];
}

/**
 * Mueve un elemento un puesto arriba o abajo DENTRO de su grupo (alternativa accesible al
 * arrastre, apartado 10): devuelve el orden completo que se envía a `items.reorder`, o
 * `null` si ya está en el borde.
 */
export function moveWithinGroup(fullOrder: readonly string[], group: readonly string[], id: string, direction: -1 | 1): string[] | null {
  const index = group.indexOf(id);
  const target = group[index + direction];
  if (index < 0 || target === undefined) return null;
  const next = [...fullOrder];
  const from = next.indexOf(id);
  const to = next.indexOf(target);
  if (from < 0 || to < 0) return null;
  next[from] = target;
  next[to] = id;
  return next;
}

/** Filtro «Lo mío» (RF-LIS-15 CA3): lo asignado a mí más lo no asignado, o solo lo mío. */
export type MineFilter = "all" | "mine" | "onlyMine";

export function filterMine<T extends { assignedToMemberId: string | null }>(items: readonly T[], memberId: string, filter: MineFilter): T[] {
  if (filter === "all") return [...items];
  return items.filter((item) => item.assignedToMemberId === memberId || (filter === "mine" && item.assignedToMemberId === null));
}
