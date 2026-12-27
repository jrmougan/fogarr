import { REMINDERS_SCOPE } from "@fogarr/core/contract";
import { tenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { documentReadersFrom } from "@/core/document-access";
import { isReminderNoticeCurrent, reminderIdOf } from "./email/reminders";
import { notificationsConfig, visibleNotifications, type VisibilityRow } from "./notifications.service";
import { loadPreferences } from "./preference-store";
import { admits, scopeOf, type OptionalChannel } from "./scope";

/** De unos avisos de UNA persona en UN hogar, lo que todavía hay que decirle: sin leer, vigente, visible para ella y sin apagar en ese canal. */
export async function stillWorthSending<T extends VisibilityRow & { readAt: Date | null; createdAt: Date; dedupeKey: string | null }>(
  rows: readonly T[],
  { householdId, recipientMemberId, userId }: { householdId: string; recipientMemberId: string; userId: string },
  channel: OptionalChannel,
): Promise<T[]> {
  const root = getRootDb();
  const preferencesOf = await loadPreferences(root, [{ householdId, userId }]);
  const wanted = await visibleNotifications(rows.filter((row) => row.readAt === null && admits(preferencesOf({ householdId, userId }), row.type, channel)));

  const reminderIds = wanted.flatMap((row) => reminderIdOf(row.dedupeKey) ?? []);
  const reminders =
    reminderIds.length === 0
      ? []
      : await root.selectFrom("core_reminder").select(["id", "status", "dueDate", "dueAt", "snoozedUntil"]).where("householdId", "=", householdId).where("id", "in", reminderIds).execute();
  const reminderById = new Map(reminders.map((reminder) => [reminder.id, reminder]));

  const readableDocuments = new Map<string, boolean>();
  for (const { refModule, refType, refId } of wanted) {
    if (refModule !== "core" || refType !== "document" || refId === null || readableDocuments.has(refId)) continue;
    const readers = await documentReadersFrom(tenantDb(root, householdId), refId, { disabledModules: notificationsConfig().disabledModules });
    readableDocuments.set(refId, readers.includes(recipientMemberId));
  }
  return wanted.filter(
    (row) =>
      (scopeOf(row.type) !== REMINDERS_SCOPE || isReminderNoticeCurrent(row, reminderById.get(reminderIdOf(row.dedupeKey) ?? ""))) &&
      (row.refModule !== "core" || row.refType !== "document" || readableDocuments.get(row.refId ?? "") === true),
  );
}
