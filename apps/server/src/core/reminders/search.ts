import type { HouseholdContext } from "@/core/kernel";
import { comparePlainDate } from "@fogarr/core/lib/dates";
import { loadVisibilityRules } from "@/core/entity-visibility";
import { remindersConfig } from "./config";
import { present, visible, type ReminderTextOptions } from "./reminders.service";
import { withAssignees } from "./store";

/**
 * Recordatorios pendientes que el miembro ve y cuyo título, ya en su idioma, cumple `matches`
 * (RF-NUC-120), por vencimiento. Se leen todos los pendientes (decenas), como en
 * `reminders.list`: el título de los de un módulo se traduce al servir y no se puede comparar en
 * SQL. Los de una entidad con `privateReminderTitles` (un medicamento, una vacuna)
 * o `searchableReminders: false` (un suministro, que puede ser un fármaco) NO se buscan.
 */
export async function searchReminders(ctx: HouseholdContext, matches: (title: string) => boolean, limit: number, options: ReminderTextOptions): Promise<Array<{ id: string; title: string; path: string }>> {
  // En pausa, como en su lista (RF-NUC-86).
  if (ctx.household.status === "ARCHIVED" || !ctx.can("core.calendar.read")) return [];
  const hidden = new Set(
    (remindersConfig().descriptors ?? []).flatMap((descriptor) => descriptor.entities.filter((entity) => entity.privateReminderTitles || entity.searchableReminders === false).map((entity) => `${descriptor.id}:${entity.type}`)),
  );
  const rows = await visible(ctx, await loadVisibilityRules()).where("status", "=", "PENDING").execute();
  const reminders = await present(ctx, await withAssignees(ctx.db, rows), options);
  return reminders
    .filter((reminder) => !(reminder.ref && hidden.has(`${reminder.ref.moduleId}:${reminder.ref.entityType}`)) && matches(reminder.title))
    .sort((a, b) => comparePlainDate(a.dueOn, b.dueOn) || (a.id < b.id ? -1 : 1))
    .slice(0, limit)
    .map((reminder) => ({ id: reminder.id, title: reminder.title, path: reminder.path ?? `/h/${ctx.householdId}/reminders/${reminder.id}` }));
}
