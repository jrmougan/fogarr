import type { Reminder } from "@fogarr/core/contract";
import { addToPlainDate, comparePlainDate, startOfDayUtc, type PlainDate } from "@fogarr/core/lib/dates";
import type { HouseholdContext } from "@/core/kernel";
import { toReminder, visible, type ReminderTextOptions } from "./reminders.service";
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
 * ÚNICO punto de filtro de lo que la agenda (y, a través de ella, los feeds ICS) enseña de los
 * recordatorios: la visibilidad de las lecturas (módulo inactivo o sin acceso, cancelados) y
 * SOLO los pendientes. Los hechos y omitidos no salen, ni los que estén sin confirmar
 * (`UNCONFIRMED`, RF-NUC-169 k) cuando existan.
 */
function shownInCalendar(ctx: HouseholdContext) {
  // RF-NUC-169 (d): showInCalendar. Cuando el cambio de turnos y rutinas añada la columna
  // `showInCalendar` a `core_reminder`, se filtra AQUÍ (`.where("showInCalendar", "=", true)`):
  // lo que no se muestra en el calendario tampoco sale en la agenda ni en los feeds ICS.
  return visible(ctx).where("status", "=", "PENDING");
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

  let rows = shownInCalendar(ctx).where((eb) => eb.or([eb("dueDate", "<=", to), eb("dueAt", "<", startOfDayUtc(addToPlainDate(to, { days: 1 }), timezone))]));
  if (!includeOverdue) rows = rows.where((eb) => eb.or([eb("dueDate", ">=", from), eb("dueAt", ">=", startOfDayUtc(from, timezone))]));

  const records = await withAssignees(ctx.db, await rows.execute());
  return records
    .map((record) => toReminder(ctx, record, options))
    .filter((reminder) => comparePlainDate(reminder.dueOn, from) >= 0 || (includeOverdue && reminder.overdue));
}
