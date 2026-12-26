import type { ReminderDue } from "@fogarr/core/kernel";

/** Lo común a las claves de todos los avisos de UNA ocurrencia (`reminderNoticeKey`): recordatorio y vencimiento. */
export const reminderNoticePrefix = (reminderId: string, due: ReminderDue): string => `reminder:${reminderId}:${due.dueDate ?? due.dueAt?.toISOString()}:`;

/** Recordatorio del que avisa una notificación, por su clave de deduplicación; `null` si no es de uno. */
export const reminderIdOf = (dedupeKey: string | null): string | null => (dedupeKey?.startsWith("reminder:") ? (dedupeKey.split(":")[1] ?? null) : null);

export interface ReminderState {
  id: string;
  status: string;
  dueDate: string | null;
  dueAt: Date | null;
  snoozedUntil: Date | null;
}

/** ¿Sigue siendo verdad lo que decía el aviso? No si se ha hecho, omitido, movido o pospuesto desde entonces. */
export function isReminderNoticeCurrent(notice: { type: string; dedupeKey: string | null; createdAt: Date }, reminder: ReminderState | undefined): boolean {
  // «Sin confirmar» avisa de una toma que ya no está pendiente, hasta que alguien diga qué pasó.
  if (reminder?.status !== (notice.type === "core.reminder.unconfirmed" ? "UNCONFIRMED" : "PENDING")) return false;
  const due = reminder.dueAt ? { dueDate: null, dueAt: reminder.dueAt } : { dueDate: reminder.dueDate ?? "", dueAt: null };
  if (!notice.dedupeKey?.startsWith(reminderNoticePrefix(reminder.id, due))) return false;
  return reminder.snoozedUntil === null || reminder.snoozedUntil.getTime() <= notice.createdAt.getTime();
}
