import { canAccessList } from "@fogarr/module-lists/domain/visibility";
import type { EventHandler } from "@/core/kernel";
import { itemReminderKey, TODO_REMINDER_KIND } from "./item-reminders";
import { changeChecked } from "./items.service";

// Dar por hecho en el NÚCLEO el recordatorio de una tarea la marca en su lista (RF-LIS-23 CA3), como si
// quien lo completó la hubiera marcado allí. Omitirlo no: no se ha hecho.
//
// Idempotente y sin orden: solo cuenta si ese recordatorio sigue siendo el del elemento. Si entretanto se
// desmarcó, o se le cambió o quitó la fecha, una entrega atrasada no lo vuelve a marcar.

interface ReminderCompletedPayload {
  reminderId: string;
  ref?: { entityId: string };
  kind: string;
  completedByMemberId?: string | null;
  origin?: "USER" | "MODULE" | "SYSTEM";
}

export const onReminderCompleted: EventHandler = async (delivery) => {
  const { reminderId, ref, kind, origin, completedByMemberId = null } = delivery.payload as ReminderCompletedPayload;
  // `MODULE`: el eco de marcarla en la lista.
  if (kind !== TODO_REMINDER_KIND || origin === "MODULE" || !ref) return;
  const itemId = ref.entityId;
  await delivery.db.transaction(async (tx) => {
    const list = await tx
      .selectFrom("lists_list")
      .selectAll()
      .where("id", "in", (eb) => eb.selectFrom("lists_item").select("listId").where("id", "=", itemId))
      .forUpdate()
      .executeTakeFirst();
    if (!list || list.archivedAt !== null) return;
    const item = await tx.selectFrom("lists_item").select("dueDate").where("id", "=", itemId).where("listId", "=", list.id).executeTakeFirst();
    const closed = await tx.selectFrom("core_reminder").select("dueDate").where("id", "=", reminderId).where("dedupeKey", "=", itemReminderKey(itemId)).where("status", "=", "DONE").executeTakeFirst();
    if (!item || !closed || item.dueDate !== closed.dueDate) return;
    // Quien ha dejado de ver la lista no aparece en ella.
    const memberId = completedByMemberId !== null && canAccessList(completedByMemberId, list) ? completedByMemberId : null;
    await changeChecked({ householdId: delivery.householdId, db: tx, actor: { kind: delivery.actor.kind, memberId }, now: delivery.now }, list, itemId, true, memberId);
  });
};
