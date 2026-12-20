import { CALENDAR_SOURCES, type CalendarSource } from "@fogarr/core/kernel";
import type { HouseholdView, WebRegistry } from "@/core/household";

/** Una fuente de la agenda tal como se enseña: el núcleo (recordatorios) o un módulo activo. */
export interface CalendarSourceInfo {
  id: CalendarSource;
  /** Clave i18n de su nombre. */
  nameKey: string;
  icon: string;
}

export const CORE_CALENDAR_SOURCE: CalendarSourceInfo = { id: "core", nameKey: "core.calendar.filter.sourceCore", icon: "CalendarClock" };

const KNOWN: readonly string[] = CALENDAR_SOURCES;

/**
 * Fuentes por las que se puede filtrar la agenda de este hogar (RF-NUC-102): el núcleo y cada
 * módulo ACTIVO, con el nombre y el icono de su descriptor, en el orden del registro.
 */
export function calendarSources(household: Pick<HouseholdView, "modules">, registry: Pick<WebRegistry, "descriptors">): CalendarSourceInfo[] {
  return [
    CORE_CALENDAR_SOURCE,
    ...registry.descriptors
      .filter((descriptor) => household.modules.includes(descriptor.id) && KNOWN.includes(descriptor.id))
      .map((descriptor) => ({ id: descriptor.id, nameKey: descriptor.nameKey, icon: descriptor.icon })),
  ];
}

/** Fuente de un elemento por su `moduleId`; uno que esta web no conoce, con su id y un icono genérico. */
export function sourceOf(sources: readonly CalendarSourceInfo[], moduleId: string): CalendarSourceInfo | null {
  return sources.find((source) => source.id === moduleId) ?? null;
}
