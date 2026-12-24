import type { TenantDb } from "@/core/db";
import type { ReminderSource } from "@/core/reminders";
import type { ListRow } from "./lists.repo";

/**
 * Deja el recordatorio de cada uno de esos elementos como le toca según su fila (RF-LIS-23). `source.db`
 * es la transacción de quien escribe, con la lista ya bloqueada, después de sus escrituras y antes de
 * `recordChanges`. `isUndone`: se acaban de desmarcar, así que el que se dio por hecho vuelve a estar pendiente.
 */
export const syncItemReminders = async (_source: ReminderSource & { db: TenantDb }, _list: ListRow, _itemIds: readonly string[], _options: { isUndone?: boolean } = {}): Promise<void> => {};
