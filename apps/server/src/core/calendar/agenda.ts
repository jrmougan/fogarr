import type { CalendarListInput, CalendarListOutput } from "@fogarr/core/contract";
import type { CalendarSource } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import type { HouseholdContext } from "@/core/kernel";

// Agenda agregada (RF-NUC-100, RF-NUC-102, RF-NUC-104). PENDIENTE de implementar.

export interface AgendaQuery {
  /** Días de la zona del hogar, ambos incluidos. */
  from: PlainDate;
  to: PlainDate;
  /** Solo esas fuentes; sin él, todas las que el miembro ve. */
  modules?: readonly CalendarSource[] | undefined;
  /** «Solo lo mío»: lo asignado a este miembro y lo que no tiene a nadie asignado. */
  memberId?: string | undefined;
  /** Suma los recordatorios pendientes vencidos antes de `from`. */
  includeOverdue?: boolean | undefined;
  /** Con `false`, `amount` sale siempre `null` (feed sin importes). Por defecto, `true`. */
  includeAmounts?: boolean | undefined;
}

export interface AgendaOptions {
  /** Traduce una clave i18n: al idioma de la petición o, en el feed, al del hogar. */
  translate: (key: string, params?: Record<string, string | number>) => string;
}

/** Núcleo de la agenda, sin el límite de rango de la API: lo usan `listCalendar` y los feeds. */
export async function listAgenda(ctx: HouseholdContext, query: AgendaQuery, options: AgendaOptions): Promise<CalendarListOutput> {
  void ctx;
  void query;
  void options;
  throw new Error("TODO(core/calendar): listAgenda");
}

/** `contract.core.calendar.list` (y la herramienta MCP): valida el rango y llama a `listAgenda`. */
export async function listCalendar(ctx: HouseholdContext, input: CalendarListInput, options: AgendaOptions): Promise<CalendarListOutput> {
  return listAgenda(ctx, { from: input.from, to: input.to, modules: input.modules, memberId: input.member, includeOverdue: input.includeOverdue }, options);
}
