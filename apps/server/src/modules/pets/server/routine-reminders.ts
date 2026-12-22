import { careSlotsOn, nextCareOccurrence } from "@fogarr/module-pets/domain/care-schedule";
import { addToPlainDate, toPlainDate, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { completeFrom, loadRotations, lockSeries, skipFrom, syncFrom, type ReminderInput } from "@/core/reminders";
import { isCurrent, refOf, type PetRow, type PetsSource } from "./common";
import { parseRoutineKey, REMINDER, routineKey } from "./reminder-keys";

// Los avisos de las rutinas (RF-MAS-100, RF-MAS-101 y RF-MAS-104): una serie semanal del núcleo por hora,
// con `SKIP`: la que nadie marca se omite sola al llegar la siguiente. Igual que las tomas, `settleRoutine`
// las deja como deben estar mirando lo que hay, y sin cambios no escribe nada. Se llama con la mascota (si
// tiene) y la rutina bloqueadas.

export const careTaskQuery = (db: TenantDb) => db.selectFrom("pets_care_task").selectAll();
export type CareTaskRow = Awaited<ReturnType<ReturnType<typeof careTaskQuery>["executeTakeFirstOrThrow"]>>;

const ms = (date: Date): number => date.getTime();
const after = (date: Date): Date => new Date(ms(date) + 1);
export const careTaskRef = (id: string) => refOf("careTask", id);

/** Recordatorios de unas rutinas, sin los retirados. */
export const routineReminders = (db: TenantDb, careTaskIds: readonly string[]) =>
  db
    .selectFrom("core_reminder")
    .select(["id", "refId", "status", "dueAt", "dedupeKey", "completedAt", "completedByMemberId"])
    .where("refModule", "=", "pets")
    .where("refType", "=", "careTask")
    .where("refId", "in", careTaskIds.length > 0 ? [...careTaskIds] : [""])
    .where("kind", "=", REMINDER.routine)
    .where("status", "<>", "CANCELLED");
export type RoutineReminder = Awaited<ReturnType<ReturnType<typeof routineReminders>["execute"]>>[number];

/** ¿Queda alguna mascota en casa, sin contar `exceptId`? Una rutina o un suministro de todas valen mientras la haya. */
export async function hasCurrentPets(db: TenantDb, exceptId = ""): Promise<boolean> {
  return (await db.selectFrom("pets_pet").select("id").where("status", "in", ["ACTIVE", "LOST"]).where("id", "<>", exceptId).limit(1).executeTakeFirst()) !== undefined;
}

/** Asignados fijos que siguen en el hogar, por rutina. */
export async function fixedAssignees(db: TenantDb, careTaskIds: readonly string[], options: { activeOnly?: boolean } = {}): Promise<Map<string, string[]>> {
  const byTask = new Map<string, string[]>();
  if (careTaskIds.length === 0) return byTask;
  let query = db.selectFrom("pets_care_task_assignee").select(["careTaskId", "memberId"]).where("careTaskId", "in", [...careTaskIds]);
  if (options.activeOnly) query = query.where("memberId", "in", (eb) => eb.selectFrom("core_member").select("id").where("status", "=", "ACTIVE"));
  for (const { careTaskId, memberId } of await query.orderBy("createdAt").orderBy("id").execute()) byTask.set(careTaskId, [...(byTask.get(careTaskId) ?? []), memberId]);
  return byTask;
}

export interface SettleRoutineOptions {
  /** La que acaba de cerrarse desde el núcleo: si ya había llegado la siguiente, se recupera. */
  closed?: { slot: string; dueAt: Date; at: Date } | undefined;
}

/** Deja los avisos de una rutina como deben estar. `pet`: la suya, o `null` si es de todas. */
export async function settleRoutine(source: PetsSource, task: CareTaskRow, pet: PetRow | null, timeZone: string, options: SettleRoutineOptions = {}): Promise<void> {
  const { db: tx, now } = source;
  const ref = careTaskRef(task.id);
  if (!task.isActive || !(pet === null ? await hasCurrentPets(tx) : isCurrent(pet))) {
    await syncFrom(source, ref, []);
    return;
  }
  await lockSeries(tx);
  const pending = await routineReminders(tx, [task.id]).where("status", "=", "PENDING").execute();
  const from = new Date(Math.min(...[now, options.closed?.dueAt, ...pending.map((row) => row.dueAt)].filter((at): at is Date => at instanceof Date).map(ms)));
  const taken = new Set<string>();
  const occurrence = (slot: string, at: Date) => `${slot}|${ms(at)}`;
  for (const row of await tx.selectFrom("pets_care_log").select(["forDate", "slot"]).where("careTaskId", "=", task.id).where("undoneAt", "is", null).where("forDate", ">=", addToPlainDate(toPlainDate(from, timeZone), { days: -1 })).execute()) {
    if (row.slot !== null) taken.add(occurrence(row.slot, zonedInstant(row.forDate, row.slot, timeZone)));
  }
  for (const row of await routineReminders(tx, [task.id]).where("status", "<>", "PENDING").where("dueAt", ">=", from).execute()) {
    for (const slot of task.timesOfDay) if (row.dueAt !== null) taken.add(occurrence(slot, row.dueAt));
  }
  const nextFree = (slot: string, start: Date): Date | null => {
    let next = nextCareOccurrence(task, slot, start, timeZone);
    while (next !== null && taken.has(occurrence(slot, next.at))) next = nextCareOccurrence(task, slot, after(next.at), timeZone);
    return next?.at ?? null;
  };
  const isPlanned = (slot: string, at: Date): boolean => {
    const date = toPlainDate(at, timeZone);
    return careSlotsOn(task, date).includes(slot) && ms(zonedInstant(date, slot, timeZone)) === ms(at);
  };

  const assignees = task.assignment === "FIXED" ? ((await fixedAssignees(tx, [task.id], { activeOnly: true })).get(task.id) ?? []) : [];
  const [rotation] = task.assignment === "ROTATION" ? await loadRotations(tx, { refs: [ref] }) : [];
  const inputs = [...task.timesOfDay].sort().flatMap((slot) => {
    const current = pending.find((row) => row.dedupeKey === routineKey(task.id, slot));
    let due: Date | null = null;
    if (current?.dueAt && ms(current.dueAt) <= ms(now)) {
      if (isPlanned(slot, current.dueAt)) due = current.dueAt;
      else {
        // Anclada a la hora siguiente por el cambio de verano: es la misma ocurrencia.
        const right = zonedInstant(toPlainDate(current.dueAt, timeZone), slot, timeZone);
        if (isPlanned(slot, right) && !taken.has(occurrence(slot, right))) due = right;
      }
    } else if (options.closed?.slot === slot) {
      const lost = nextFree(slot, after(options.closed.dueAt));
      if (lost !== null && ms(lost) <= ms(options.closed.at)) due = lost;
    }
    due ??= nextFree(slot, now);
    return due === null
      ? []
      : [
          {
            kind: REMINDER.routine,
            dedupeKey: routineKey(task.id, slot),
            titleKey: pet === null ? "pets.reminder.sharedRoutine" : "pets.reminder.routine",
            titleParams: { ...(pet === null ? {} : { pet: pet.name }), routine: task.title },
            dueAt: due,
            recurrence: { unit: "WEEK", every: 1, anchor: "DUE", weekdays: task.daysOfWeek },
            leadTimes: [],
            missedPolicy: "SKIP",
            showInCalendar: task.showInCalendar,
            overdueNotifyMinutes: task.notifyAfterMinutes ?? undefined,
            ...(rotation ? { rotationId: rotation.id } : { assigneeMemberIds: assignees }),
          } satisfies Omit<Extract<ReminderInput, { titleKey: string }>, "ref">,
        ];
  });
  await syncFrom(source, ref, inputs);
}

const NOBODY = { kind: "system" as const, memberId: null };

/** La pendiente de la misma hora anterior a `at`, si la hay. */
export async function earlierRoutine(tx: TenantDb, careTaskId: string, slot: string, at: Date): Promise<{ id: string; dueAt: Date } | null> {
  const row = await routineReminders(tx, [careTaskId]).where("status", "=", "PENDING").where("dedupeKey", "=", routineKey(careTaskId, slot)).where("dueAt", "<", at).executeTakeFirst();
  return row?.dueAt ? { id: row.id, dueAt: row.dueAt } : null;
}

/**
 * La ocurrencia (`forDate`, `slot`) acaba de quedar marcada (su fila ya está escrita): cierra su recordatorio
 * pendiente en la transacción de la marca. La que ya se omitió sola no se toca.
 */
export async function closeRoutineAt(source: PetsSource, task: CareTaskRow, pet: PetRow | null, occurrence: { forDate: PlainDate; slot: string }, status: "DONE" | "SKIPPED", timeZone: string): Promise<void> {
  const { db: tx, now } = source;
  const at = zonedInstant(occurrence.forDate, occurrence.slot, timeZone);
  await lockSeries(tx);
  // La anterior llegó y nadie la marcó: se omite ya, como haría el trabajo del núcleo al llegar ésta. Si
  // esperase, el trabajo crearía la recién marcada y avisaría de algo hecho. No es de nadie: no deja registro.
  const earlier = await earlierRoutine(tx, task.id, occurrence.slot, at);
  if (earlier) await skipFrom({ ...source, actor: NOBODY }, earlier.id);
  for (const reminder of await routineReminders(tx, [task.id]).where("status", "=", "PENDING").where("dueAt", "=", at).orderBy("id").execute()) {
    if (parseRoutineKey(reminder.dedupeKey)?.slot !== occurrence.slot) continue;
    // Ya llegó la siguiente: cerrarla ahora haría que el núcleo la saltara. El trabajo la omite sola en
    // cuanto pase y crea esa siguiente con su aviso.
    const next = nextCareOccurrence(task, occurrence.slot, after(at), timeZone);
    if (next !== null && ms(next.at) <= ms(now)) continue;
    if (status === "DONE") await completeFrom(source, reminder.id);
    else await skipFrom(source, reminder.id);
  }
  await settleRoutine(source, task, pet, timeZone);
}
