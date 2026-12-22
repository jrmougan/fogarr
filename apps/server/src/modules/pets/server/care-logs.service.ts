import { careSlotsOn } from "@fogarr/module-pets/domain/care-schedule";
import type { CareLog } from "@fogarr/module-pets/domain/types";
import { ForbiddenError } from "@fogarr/core/kernel";
import { addToPlainDate, toPlainDate, zonedInstant } from "@fogarr/core/lib/dates";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import type { TenantDb } from "@/core/db";
import { emitFrom } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { lockSeries } from "@/core/reminders";
import { lockCareTask } from "./care-reminders";
import { canUndoLog, doneAt, lockPet, refOf, sourceOf, todayOf, type PetsSource } from "./common";
import type { In, Out } from "./contract-types";
import { idReused, invalid, notFound } from "./errors";
import { careTaskRef, closeRoutineAt, earlierRoutine, routineReminders, type CareTaskRow, type RoutineReminder } from "./routine-reminders";

// Marcar rutinas y apuntar cuidados sueltos (RF-MAS-102 y RF-MAS-103). De intención, como las tomas: la
// primera marca de cada ocurrencia (`careTaskId`, `forDate`, `slot`) es la que vale.

const logQuery = (db: TenantDb) => db.selectFrom("pets_care_log").selectAll();
export type CareLogRow = Awaited<ReturnType<ReturnType<typeof logQuery>["executeTakeFirstOrThrow"]>>;

const toCareLog = (ctx: HouseholdContext, row: CareLogRow): CareLog => ({
  id: row.id,
  petId: row.petId,
  careTaskId: row.careTaskId,
  kind: row.kind,
  title: row.title,
  forDate: row.forDate,
  slot: row.slot,
  status: row.status,
  loggedAt: row.loggedAt.toISOString(),
  loggedByMemberId: row.loggedByMemberId,
  notes: row.notes,
  canUndo: canUndoLog(ctx, "pets.care.log", row.loggedByMemberId),
});

type NewLog = Omit<CareLogRow, "id" | "householdId" | "undoneAt" | "createdAt" | "updatedAt"> & { id?: string | undefined };

/** Escribe la fila de un cuidado, si nadie ha escrito ya la de esa ocurrencia. */
export async function insertCareLog(source: PetsSource, log: NewLog): Promise<CareLogRow | undefined> {
  const { db: tx, now, actor } = source;
  const row = await tx
    .insertInto("pets_care_log")
    .values({ ...log, id: log.id ?? createId(), createdAt: now, updatedAt: now })
    .onConflict((conflict) => conflict.doNothing())
    .returningAll()
    .executeTakeFirst();
  if (row) {
    const ref = row.careTaskId !== null ? careTaskRef(row.careTaskId) : row.petId !== null ? refOf("pet", row.petId) : undefined;
    await emitFrom(
      { householdId: source.householdId, db: tx, actor, now },
      "pets.careLog.recorded",
      { careLogId: row.id, ...(row.careTaskId === null ? {} : { careTaskId: row.careTaskId }), ...(row.petId === null ? {} : { petId: row.petId }), status: row.status },
      ref ? { ref } : {},
    );
  }
  return row;
}

/** La fila de una ocurrencia de una rutina: guarda su título y su tipo, que siguen ahí cuando la rutina se borra. */
export const routineLog = (task: CareTaskRow, forDate: CareLogRow["forDate"], slot: string) => ({ petId: task.petId, careTaskId: task.id, kind: task.kind, title: task.title, forDate, slot });

/** La fila de una rutina cerrada desde el núcleo: con quien la marcó y a la hora en que lo hizo. */
export async function absorbRoutine(source: PetsSource, task: CareTaskRow, reminder: RoutineReminder, slot: string, timeZone: string): Promise<CareLogRow | undefined> {
  // Omitida sin nadie: se omitió sola al llegar la siguiente, y eso no deja registro.
  if (reminder.dueAt === null || (reminder.status !== "DONE" && !(reminder.status === "SKIPPED" && reminder.completedByMemberId !== null))) return undefined;
  return insertCareLog(
    { ...source, actor: { kind: source.actor.kind, memberId: reminder.completedByMemberId } },
    { ...routineLog(task, toPlainDate(reminder.dueAt, timeZone), slot), status: reminder.status, loggedAt: reminder.completedAt ?? source.now, loggedByMemberId: reminder.completedByMemberId, notes: null },
  );
}

export async function logCare(ctx: HouseholdContext, input: In["careLogs"]["create"], _t: Translate): Promise<Out["careLogs"]["create"]> {
  requirePermission(ctx, "pets.care.log");
  if (input.id !== undefined && !isClientId(input.id)) throw invalid("id", "El identificador de cliente no es un cuid2");
  const today = todayOf(ctx);
  const forDate = input.forDate ?? today;
  return ctx.db.transaction(async (tx) => {
    const { careTaskId } = input;
    const locked = careTaskId === undefined ? null : await lockCareTask(tx, careTaskId);
    if (careTaskId !== undefined && !locked) throw notFound("Rutina");
    if (locked === null && input.petId != null) await lockPet(tx, input.petId);

    if (input.id !== undefined) {
      const own = await logQuery(tx).where("id", "=", input.id).executeTakeFirst();
      if (own) {
        const same = own.careTaskId === (careTaskId ?? null) && (careTaskId === undefined ? own.petId === (input.petId ?? null) && own.kind === input.kind : own.forDate === forDate && own.slot === (input.slot ?? null));
        if (!same) throw idReused();
        if (own.undoneAt === null) return { ...toCareLog(ctx, own), alreadyLogged: false };
      }
    }
    if (forDate > addToPlainDate(today, { days: 1 })) throw invalid("forDate", "No se puede marcar con más de un día de antelación");
    const source = sourceOf(ctx, tx);
    const mark = { status: input.status, loggedAt: doneAt(ctx, input.loggedAt), loggedByMemberId: ctx.member.id, notes: input.notes ?? null };

    if (locked === null) {
      if (input.kind === undefined) throw invalid("kind", "Indica qué cuidado es");
      if (input.slot !== undefined) throw invalid("slot", "La hora solo va con una rutina");
      const row = await insertCareLog(source, { ...mark, id: input.id, petId: input.petId ?? null, careTaskId: null, kind: input.kind, title: input.title ?? null, forDate, slot: null });
      if (!row) throw idReused();
      return { ...toCareLog(ctx, row), alreadyLogged: false };
    }

    const { task, pets } = locked;
    const { slot } = input;
    if (slot === undefined) throw invalid("slot", "Indica la hora de la rutina");
    if (input.petId != null && input.petId !== task.petId) throw invalid("petId", "La rutina no es de esa mascota");
    if (input.kind !== undefined && input.kind !== task.kind) throw invalid("kind", "En una rutina, el tipo es el suyo");
    const known = await logQuery(tx).where("careTaskId", "=", task.id).where("forDate", "=", forDate).where("slot", "=", slot).executeTakeFirst();
    if (known && known.undoneAt === null) return { ...toCareLog(ctx, known), alreadyLogged: true };

    const { timezone } = ctx.household;
    const at = zonedInstant(forDate, slot, timezone);
    await lockSeries(tx);
    const pet = task.petId === null ? null : pets.get(task.petId);
    if (known) {
      // Se desmarcó: vuelve a estar libre para quien la marque ahora.
      await tx.deleteFrom("pets_care_log").where("id", "=", known.id).execute();
    } else {
      // Otra persona la marcó desde los recordatorios y su evento aún no ha llegado: la suya es la primera.
      const closed = await routineReminders(tx, [task.id]).where("dueAt", "=", at).where("status", "in", ["DONE", "SKIPPED"]).orderBy("id").execute();
      for (const reminder of closed) {
        const absorbed = await absorbRoutine(source, task, reminder, slot, timezone);
        if (!absorbed) continue;
        if (pet !== undefined) await closeRoutineAt(source, task, pet, { forDate, slot }, absorbed.status, timezone);
        return { ...toCareLog(ctx, absorbed), alreadyLogged: true };
      }
    }
    if (!careSlotsOn(task, forDate).includes(slot)) {
      // Se cambió la rutina, pero esa ocurrencia existió.
      const existed = await routineReminders(tx, [task.id]).where("dueAt", "=", at).limit(1).executeTakeFirst();
      if (!existed) throw invalid(task.timesOfDay.includes(slot) ? "forDate" : "slot", "La rutina no toca entonces");
    }
    const earlier = await earlierRoutine(tx, task.id, slot, at);
    if (earlier && earlier.dueAt.getTime() > ctx.now.getTime()) throw invalid("forDate", "Antes toca otra vez que aún no ha llegado");
    const row = await insertCareLog(source, { ...mark, id: input.id, ...routineLog(task, forDate, slot) });
    if (!row) throw idReused();
    if (pet !== undefined) await closeRoutineAt(source, task, pet, { forDate, slot }, row.status, timezone);
    return { ...toCareLog(ctx, row), alreadyLogged: false };
  });
}

/** Desmarca un cuidado. La fila de una rutina se queda como «desmarcada», para que un evento atrasado no la devuelva. El recordatorio no se reabre (RF-MAS-102 b): vuelve a verse sin marcar y no avisa. */
export async function undoCare(ctx: HouseholdContext, input: In["careLogs"]["remove"], _t: Translate): Promise<Out["careLogs"]["remove"]> {
  requirePermission(ctx, "pets.care.log");
  return ctx.db.transaction(async (tx) => {
    const row = await logQuery(tx).where("id", "=", input.careLogId).forUpdate().executeTakeFirst();
    if (!row || row.undoneAt !== null) throw notFound("Cuidado");
    if (!canUndoLog(ctx, "pets.care.log", row.loggedByMemberId)) throw new ForbiddenError("Solo puedes deshacer lo que has marcado tú");
    if (row.careTaskId === null) await tx.deleteFrom("pets_care_log").where("id", "=", row.id).execute();
    else await tx.updateTable("pets_care_log").set({ undoneAt: ctx.now, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    return { id: row.id, deleted: true as const };
  });
}
