import type { EventDelivery, EventHandler } from "@/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { closeFromCore } from "./task-closing";
import { findLockedTask } from "./task-records";
import { householdTimezone, parseTaskReminderKey, TASK_REMINDER_KIND } from "./task-reminders";

// El recordatorio de una tarea se marcó u omitió desde el NÚCLEO (apartado 8.3, reglas 3 y 4): el
// resultado es el mismo que hacerlo aquí. Quien escribe es quien lo marcó.
//
// Idempotente y sin orden: solo cierra la ocurrencia que dice la clave, y solo si sigue siendo la
// actual. Una entrega repetida, atrasada o de algo que el módulo ya cerró no hace nada.

interface ReminderClosedPayload {
  kind: string;
  dedupeKey?: string;
  completedOn?: string;
  completedByMemberId?: string | null;
  origin?: "USER" | "MODULE" | "SYSTEM";
}

async function closeTask(delivery: EventDelivery, kind: "complete" | "skip"): Promise<void> {
  const payload = delivery.payload as ReminderClosedPayload;
  // `MODULE`: el eco de completar o saltar desde el propio módulo.
  if (payload.kind !== TASK_REMINDER_KIND || payload.origin === "MODULE") return;
  const target = parseTaskReminderKey(payload.dedupeKey);
  if (!target) return;
  await delivery.db.transaction(async (tx) => {
    const row = await findLockedTask(tx, target.taskId);
    if (!row || row.status !== "ACTIVE" || row.occurrenceSeq !== target.occurrenceSeq) return;
    const day = payload.completedOn ?? todayIn(await householdTimezone(tx), delivery.occurredAt);
    const memberId = payload.completedByMemberId ?? null;
    await closeFromCore({ householdId: delivery.householdId, db: tx, actor: { kind: delivery.actor.kind, memberId }, now: delivery.now }, row, { kind, on: day });
  });
}

export const onReminderCompleted: EventHandler = (delivery) => closeTask(delivery, "complete");
export const onReminderSkipped: EventHandler = (delivery) => closeTask(delivery, "skip");
