import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { cancelByKeyFrom, completeFrom, upsertFrom, type ReminderInput } from "@/core/reminders";
import { carersOf, type PetRow, type PetsSource } from "./common";

// Lo que las pautas y las visitas hacen con sus recordatorios.

/** Responsable de la mascota, si sigue siendo miembro: entre su baja y el evento que lo retira, el núcleo rechazaría asignarle nada. */
export async function activeCarers(tx: TenantDb, pet: Pick<PetRow, "primaryCarerMemberId">): Promise<string[]> {
  const ids = carersOf(pet);
  if (ids.length === 0) return [];
  return (await tx.selectFrom("core_member").select("id").where("id", "in", ids).where("status", "=", "ACTIVE").execute()).map((row) => row.id);
}

/**
 * Declara un recordatorio. Repetirlo no cambia nada ni resucita uno ya cerrado con esa fecha. `again`: vuelve
 * a hacer falta (se corrigió lo que lo daba por hecho, o alguien repuso la fecha). Como el núcleo no reabre
 * uno cerrado, se declara primero con otra fecha.
 */
export async function declareReminder(source: PetsSource, input: ReminderInput, again = false): Promise<void> {
  if (again) {
    const closed = await source.db.selectFrom("core_reminder").select(["dueDate", "dueAt"]).where("dedupeKey", "=", input.dedupeKey).where("status", "in", ["DONE", "SKIPPED"]).executeTakeFirst();
    if (closed && input.dueDate !== undefined && closed.dueDate === input.dueDate) await upsertFrom(source, { ...input, dueDate: addToPlainDate(input.dueDate, { days: 1 }) });
    if (closed && input.dueAt !== undefined && closed.dueAt?.getTime() === input.dueAt.getTime()) await upsertFrom(source, { ...input, dueAt: new Date(input.dueAt.getTime() + 86_400_000) });
  }
  await upsertFrom(source, input);
}

/** Cierra el pendiente de una clave: hecho el día `doneOn` o, con `null`, cancelado. Sin pendiente, nada. */
export async function closeReminder(source: PetsSource, dedupeKey: string, doneOn: PlainDate | null): Promise<void> {
  if (doneOn === null) return cancelByKeyFrom(source, dedupeKey);
  const pending = await source.db.selectFrom("core_reminder").select("id").where("dedupeKey", "=", dedupeKey).where("status", "=", "PENDING").executeTakeFirst();
  if (pending) await completeFrom(source, pending.id, { completedOn: doneOn });
}
