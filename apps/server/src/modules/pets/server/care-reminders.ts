import type { TenantDb } from "@/core/db";
import { cancelForFrom } from "@/core/reminders";
import { lockIfExists, refOf, timezoneOf, type PetRow, type PetsSource } from "./common";
import { medicationQuery, settleDoses, type MedicationRow } from "./dose-reminders";
import { careTaskQuery, careTaskRef, hasCurrentPets, routineReminders, settleRoutine, type CareTaskRow } from "./routine-reminders";

// Los avisos de los cuidados de una mascota: sus tomas (`dose-reminders.ts`) y sus rutinas
// (`routine-reminders.ts`).

/**
 * Bloquea lo que pueden tocar los avisos de una mascota: sus medicaciones, sus rutinas, las de todas y sus pólizas. Antes de
 * pedir el turno de los recordatorios (`lockSeries`): marcar una rutina de todas bloquea primero la rutina y
 * después pide ese turno, y al revés se esperarían el uno al otro.
 */
export async function lockCare(tx: TenantDb, petId: string): Promise<void> {
  await tx.selectFrom("pets_medication").select("id").where("petId", "=", petId).orderBy("id").forUpdate().execute();
  await tx.selectFrom("pets_care_task").select("id").where((eb) => eb.or([eb("petId", "=", petId), eb("petId", "is", null)])).orderBy("id").forUpdate().execute();
  await tx.selectFrom("pets_insurance_policy").select("id").where("id", "in", (eb) => eb.selectFrom("pets_insurance_policy_pet").select("policyId").where("petId", "=", petId)).orderBy("id").forUpdate().execute();
}

/** Declara los avisos de las tomas y de las rutinas PROPIAS de una mascota en casa (las de todas las mascotas no son de ninguna). */
export async function syncCareReminders(source: PetsSource, pet: PetRow): Promise<void> {
  const { db: tx } = source;
  await lockCare(tx, pet.id);
  const timeZone = await timezoneOf(tx);
  for (const medication of await medicationQuery(tx).where("petId", "=", pet.id).where("status", "in", ["ACTIVE", "PAUSED"]).orderBy("id").execute()) {
    await settleDoses(source, pet, medication, timeZone);
  }
  for (const task of await careTaskQuery(tx).where("petId", "=", pet.id).orderBy("id").execute()) await settleRoutine(source, task, pet, timeZone);
  await wakeShared(source, timeZone);
}

/** Con la primera mascota en casa vuelven a avisar las rutinas de todas, que se callaron con la última. */
async function wakeShared(source: PetsSource, timeZone: string): Promise<void> {
  const { db: tx } = source;
  const shared = await tx.selectFrom("pets_care_task").select("id").where("petId", "is", null).where("isActive", "=", true).orderBy("id").execute();
  if (shared.length === 0) return;
  const awake = new Set((await routineReminders(tx, shared.map((row) => row.id)).where("status", "=", "PENDING").execute()).map((row) => row.refId));
  const asleep = shared.filter((row) => !awake.has(row.id)).map((row) => row.id);
  if (asleep.length > 0) await settleShared(source, timeZone, asleep);
}

/** Las rutinas de todas las mascotas; con `ids`, solo esas. */
export async function settleShared(source: PetsSource, timeZone: string, ids?: readonly string[]): Promise<void> {
  let query = careTaskQuery(source.db).where("petId", "is", null);
  if (ids) query = query.where("id", "in", [...ids]);
  for (const task of await query.orderBy("id").forUpdate().execute()) await settleRoutine(source, task, null, timeZone);
}

/** Cancela sus medicaciones, desactiva sus rutinas y retira sus avisos, también las tomas sin confirmar. */
export async function stopCare(source: PetsSource, petId: string): Promise<void> {
  const { db: tx, now } = source;
  await lockCare(tx, petId);
  const medications = await tx.selectFrom("pets_medication").select("id").where("petId", "=", petId).orderBy("id").execute();
  await tx.updateTable("pets_medication").set({ status: "CANCELLED", nextDoseAt: null, updatedAt: now }).where("petId", "=", petId).where("status", "in", ["ACTIVE", "PAUSED"]).execute();
  const tasks = await tx.selectFrom("pets_care_task").select("id").where("petId", "=", petId).orderBy("id").execute();
  await tx.updateTable("pets_care_task").set({ isActive: false, updatedAt: now }).where("petId", "=", petId).where("isActive", "=", true).execute();
  for (const { id } of medications) await cancelForFrom(source, refOf("medication", id));
  for (const { id } of tasks) await cancelForFrom(source, careTaskRef(id));
  if (!(await hasCurrentPets(tx))) await settleShared(source, await timezoneOf(tx));
}

// ---------------------------------------------------------------------------------------
// Bloqueos, siempre en el mismo orden: mascota → medicación o rutina

/** Una medicación y su mascota, bloqueadas; `null` si ya no existen. */
export async function lockMedication(tx: TenantDb, medicationId: string): Promise<{ pet: PetRow; medication: MedicationRow } | null> {
  // La mascota de una medicación no cambia nunca.
  const found = await tx.selectFrom("pets_medication").select("petId").where("id", "=", medicationId).executeTakeFirst();
  const pet = found && (await lockIfExists(tx, found.petId));
  const medication = pet && (await medicationQuery(tx).where("id", "=", medicationId).forUpdate().executeTakeFirst());
  return pet && medication ? { pet, medication } : null;
}

/** Una rutina y su mascota (`null`: de todas), bloqueadas. `alsoPetId`: otra mascota a la que se va a pasar. */
export async function lockCareTask(tx: TenantDb, careTaskId: string, alsoPetId?: string | null): Promise<{ task: CareTaskRow; pets: Map<string, PetRow> } | null> {
  const pets = new Map<string, PetRow>();
  for (;;) {
    const found = await tx.selectFrom("pets_care_task").select("petId").where("id", "=", careTaskId).executeTakeFirst();
    if (!found) return null;
    for (const id of [...new Set([found.petId, alsoPetId])].filter((value): value is string => typeof value === "string" && !pets.has(value)).sort()) {
      const pet = await lockIfExists(tx, id);
      if (pet) pets.set(id, pet);
    }
    const task = await careTaskQuery(tx).where("id", "=", careTaskId).forUpdate().executeTakeFirst();
    if (!task) return null;
    // Alguien la pasó a otra mascota mientras se esperaba: se bloquea también esa.
    if (task.petId === null || pets.has(task.petId)) return { task, pets };
  }
}
