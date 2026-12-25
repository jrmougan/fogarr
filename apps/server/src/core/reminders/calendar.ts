import type { Reminder } from "@fogarr/core/contract";
import { addToPlainDate, comparePlainDate, startOfDayUtc, type PlainDate } from "@fogarr/core/lib/dates";
import { loadVisibilityRules, type VisibilityRule } from "@/core/entity-visibility";
import type { HouseholdContext } from "@/core/kernel";
import { present, visible, type ReminderTextOptions } from "./reminders.service";
import { withAssignees } from "./store";

// Recordatorios para la agenda del hogar (docs/spec/01-nucleo.md, RF-NUC-100, RF-NUC-85 y
// RF-NUC-86). Solo lectura: la agenda (`@/core/calendar`) los fusiona con lo que aportan los
// módulos. Como en `reminders.list`, se leen todos los del rango (decenas) y se recortan aquí.

export interface CalendarReminderQuery {
  /** Días de la zona del hogar, ambos incluidos. */
  from: PlainDate;
  to: PlainDate;
  /** Suma los pendientes ya vencidos con el día antes de `from` (RF-NUC-85). */
  includeOverdue: boolean;
}

/**
 * ÚNICO punto de filtro de lo que la agenda (y MCP, que la usa) enseña de los recordatorios: la
 * visibilidad de las lecturas (módulo inactivo o sin acceso, cancelados), SOLO los pendientes y
 * solo los que salen en el calendario (`showInCalendar`, RF-NUC-169 d). Los hechos, los omitidos
 * y las tomas sin confirmar (`UNCONFIRMED`, RF-NUC-169 k) no salen: estas las enseñan la lista de
 * recordatorios y «Próximamente». Un recordatorio por turnos (RF-NUC-168) es uno más: su
 * asignado es el del turno y `reminder.rotation` lleva el turno.
 */
function shownInCalendar(ctx: HouseholdContext, rules: readonly VisibilityRule[]) {
  return visible(ctx, rules).where("status", "=", "PENDING").where("showInCalendar", "=", true);
}

/**
 * Los recordatorios pendientes que vencen entre `from` y `to` (día de vencimiento en la zona
 * del hogar: `dueDate` o el día de `dueAt`) y, con `includeOverdue`, los vencidos de antes.
 * Con el hogar archivado están en pausa: ninguno (RF-NUC-86). No comprueba permisos: lo hace
 * quien llama (`listAgenda`, con `core.calendar.read`).
 */
export async function listCalendarReminders(ctx: HouseholdContext, query: CalendarReminderQuery, options: ReminderTextOptions): Promise<Reminder[]> {
  if (ctx.household.status === "ARCHIVED") return [];
  const { timezone } = ctx.household;
  const { from, to, includeOverdue } = query;

  let rows = shownInCalendar(ctx, await loadVisibilityRules()).where((eb) => eb.or([eb("dueDate", "<=", to), eb("dueAt", "<", startOfDayUtc(addToPlainDate(to, { days: 1 }), timezone))]));
  if (!includeOverdue) rows = rows.where((eb) => eb.or([eb("dueDate", ">=", from), eb("dueAt", ">=", startOfDayUtc(from, timezone))]));

  const records = await withAssignees(ctx.db, await rows.execute());
  return (await present(ctx, records, options)).filter((reminder) => comparePlainDate(reminder.dueOn, from) >= 0 || (includeOverdue && reminder.overdue));
}
