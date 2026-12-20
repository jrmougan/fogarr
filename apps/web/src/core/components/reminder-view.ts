import type { Reminder } from "@fogarr/core/contract";
import { addToPlainDate, formatPlainDate, type PlainDate } from "@fogarr/core/lib/dates";

// Cómo se enseña un recordatorio: grupos por vencimiento y fechas en la zona DEL HOGAR.

/** Grupos de la lista de pendientes, en el orden en que se pintan. */
export const REMINDER_GROUPS = ["overdue", "today", "week", "later"] as const;
export type ReminderGroup = (typeof REMINDER_GROUPS)[number];

/** «Próximos 7 días»: hasta hoy + 7, incluido. */
const WEEK_DAYS = 7;

type DueView = Pick<Reminder, "overdue" | "dueOn">;

/** Vencido según el servidor o, si la respuesta es de antes de medianoche, según el día de hoy. */
export function isOverdue(reminder: DueView, today: PlainDate): boolean {
  return reminder.overdue || reminder.dueOn < today;
}

export function reminderGroup(reminder: DueView, today: PlainDate): ReminderGroup {
  if (isOverdue(reminder, today)) return "overdue";
  if (reminder.dueOn === today) return "today";
  return reminder.dueOn <= addToPlainDate(today, { days: WEEK_DAYS }) ? "week" : "later";
}

/** Los grupos que tienen algo, en orden; dentro de cada uno se conserva el de la API. */
export function groupReminders<T extends DueView>(items: readonly T[], today: PlainDate): Array<{ group: ReminderGroup; items: T[] }> {
  return REMINDER_GROUPS.map((group) => ({ group, items: items.filter((item) => reminderGroup(item, today) === group) })).filter((entry) => entry.items.length > 0);
}

const DAY_FORMAT = { weekday: "short", day: "numeric", month: "short", year: "numeric" } as const;

export function formatReminderDay(day: PlainDate, locale: string): string {
  return formatPlainDate(day, locale, DAY_FORMAT);
}

/** Un instante, con día y hora de la zona del hogar (no la del navegador). */
export function formatReminderInstant(instant: string, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { ...DAY_FORMAT, hour: "numeric", minute: "2-digit", timeZone }).format(new Date(instant));
}

/** Vencimiento: el día o, en los que tienen hora, el día y la hora. */
export function formatReminderDue(reminder: Pick<Reminder, "dueOn" | "dueAt">, locale: string, timeZone: string): string {
  return reminder.dueAt === null ? formatReminderDay(reminder.dueOn, locale) : formatReminderInstant(reminder.dueAt, locale, timeZone);
}
