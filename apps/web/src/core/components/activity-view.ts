import type { ActivityEntry } from "@fogarr/core/contract";
import { entityRefKey, isModuleId, type EntityRef, type OwnerId } from "@fogarr/core/kernel";
import { toPlainDate, type PlainDate } from "@fogarr/core/lib/dates";

/** Filtros de la página de actividad tal como van en la URL (RF-NUC-111). */
export interface ActivitySearch {
  module?: OwnerId;
  member?: string;
}

/** Un valor que no se entiende se ignora. */
export function parseActivitySearch(search: Record<string, unknown>): ActivitySearch {
  const { module, member } = search;
  return {
    ...(typeof module === "string" && (module === "core" || isModuleId(module)) ? { module } : {}),
    ...(typeof member === "string" && /^[\w-]{1,64}$/.test(member) ? { member } : {}),
  };
}

/** La entidad de una entrada, si su propietario es uno que esta web conoce. */
export function activityRef(entry: Pick<ActivityEntry, "ref">): EntityRef | null {
  const { ref } = entry;
  if (!ref || !(ref.moduleId === "core" || isModuleId(ref.moduleId))) return null;
  return { moduleId: ref.moduleId, entityType: ref.entityType, entityId: ref.entityId };
}

/** Entidades distintas de unas entradas, para resolverlas de una vez (`entities.resolve` admite 100). */
export function activityRefs(entries: readonly ActivityEntry[]): EntityRef[] {
  const refs = new Map<string, EntityRef>();
  for (const entry of entries) {
    const ref = activityRef(entry);
    if (ref) refs.set(entityRefKey(ref), ref);
  }
  return [...refs.values()];
}

export interface ActivityDay<T> {
  day: PlainDate;
  items: T[];
}

/** Agrupa por día en la zona del hogar, en el orden de entrada (de lo más reciente a lo más antiguo). */
export function groupActivityByDay<T>(items: readonly T[], createdAt: (item: T) => string, timeZone: string): Array<ActivityDay<T>> {
  const days: Array<ActivityDay<T>> = [];
  for (const item of items) {
    const day = toPlainDate(new Date(createdAt(item)), timeZone);
    const last = days.at(-1);
    if (last?.day === day) last.items.push(item);
    else days.push({ day, items: [item] });
  }
  return days;
}
