import type { EntityRef } from "@fogarr/core/kernel";
import type { EventDelivery, EventHandler } from "@/core/kernel";
import { lockSeries } from "@/core/reminders";
import { lockCareTask, lockMedication } from "./care-reminders";
import { absorbRoutine } from "./care-logs.service";
import { timezoneOf, type PetsSource } from "./common";
import { doseReminders, keepsDoses, settleDoses, slotOfReminder } from "./dose-reminders";
import { absorbDose } from "./doses.service";
import { parseRoutineKey, REMINDER } from "./reminder-keys";
import { routineReminders, settleRoutine } from "./routine-reminders";

// Una toma o una rutina se marcó u omitió desde el NÚCLEO (apartados 8.5 y 9.2), o nadie marcó una toma. La
// entrega puede repetirse, llegar tarde o desordenada: por eso no se cree lo que dice el evento, sino el
// estado ACTUAL de su recordatorio. Una toma que entretanto se desmarcó vuelve a estar sin confirmar y no
// reaparece.

interface ReminderPayload {
  reminderId: string;
  kind: string;
  ref?: EntityRef;
  dedupeKey?: string;
  origin?: "USER" | "MODULE" | "SYSTEM";
}

const within = (delivery: EventDelivery, work: (source: PetsSource) => Promise<void>): Promise<void> =>
  delivery.db.transaction((tx) => work({ householdId: delivery.householdId, db: tx, actor: delivery.actor, now: delivery.now }));

/** Pone al día las tomas de una medicación; si el recordatorio sigue cerrado, deja antes su fila. */
async function onDose(source: PetsSource, payload: ReminderPayload & { ref: EntityRef }, closed: boolean): Promise<void> {
  const { db: tx } = source;
  const locked = await lockMedication(tx, payload.ref.entityId);
  if (!locked || !keepsDoses(locked.pet, locked.medication)) return;
  const { pet, medication } = locked;
  const timeZone = await timezoneOf(tx);
  await lockSeries(tx);
  const reminder = closed ? await doseReminders(tx, [medication.id]).where("id", "=", payload.reminderId).executeTakeFirst() : undefined;
  if (closed && (!reminder || !(await absorbDose(source, medication, reminder)))) return;
  await settleDoses(source, pet, medication, timeZone, {
    closed: reminder?.dueAt && reminder.completedAt ? { slot: slotOfReminder(medication.id, payload.dedupeKey, reminder.dueAt, timeZone), dueAt: reminder.dueAt, at: reminder.completedAt } : undefined,
  });
}

async function onRoutine(source: PetsSource, payload: ReminderPayload & { ref: EntityRef }): Promise<void> {
  const { db: tx } = source;
  const key = parseRoutineKey(payload.dedupeKey);
  const locked = key && (await lockCareTask(tx, key.careTaskId));
  if (!key || !locked) return;
  const { task, pets } = locked;
  const timeZone = await timezoneOf(tx);
  await lockSeries(tx);
  const reminder = await routineReminders(tx, [task.id]).where("id", "=", payload.reminderId).executeTakeFirst();
  if (!reminder || !(await absorbRoutine(source, task, reminder, key.slot, timeZone))) return;
  const pet = task.petId === null ? null : pets.get(task.petId);
  if (pet === undefined) return;
  await settleRoutine(source, task, pet, timeZone, { closed: reminder.dueAt && reminder.completedAt ? { slot: key.slot, dueAt: reminder.dueAt, at: reminder.completedAt } : undefined });
}

const onClosed: EventHandler = async (delivery) => {
  const payload = delivery.payload as ReminderPayload;
  // `MODULE`: el eco de marcar aquí. `SYSTEM`: una rutina que se omitió sola.
  const { ref } = payload;
  if (payload.origin !== "USER" || ref?.moduleId !== "pets") return;
  if (payload.kind === REMINDER.dose) await within(delivery, (source) => onDose(source, { ...payload, ref }, true));
  else if (payload.kind === REMINDER.routine) await within(delivery, (source) => onRoutine(source, { ...payload, ref }));
};

export const onReminderCompleted: EventHandler = onClosed;
export const onReminderSkipped: EventHandler = onClosed;

/** Una toma quedó sin confirmar: en una pauta de una en una, la siguiente la crea el módulo (RF-MAS-46 g). */
export const onReminderUnconfirmed: EventHandler = async (delivery) => {
  const payload = delivery.payload as ReminderPayload;
  const { ref } = payload;
  if (payload.kind === REMINDER.dose && ref?.moduleId === "pets") await within(delivery, (source) => onDose(source, { ...payload, ref }, false));
};
