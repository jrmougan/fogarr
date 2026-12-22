import type { PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { cancelForFrom, pendingOfType } from "@/core/reminders";
import { refreshCarePlans } from "./care-plan-refresh";
import { refOf, type PetRow, type PetsSource } from "./common";
import { activeCarers, declareReminder } from "./declare-reminder";
import { followUpKey, REMINDER, visitKey } from "./reminder-keys";

// Avisos de salud de una mascota: pautas (`care-plan-refresh.ts`), citas y revisiones (RF-MAS-50 y RF-MAS-52).

export const visitQuery = (db: TenantDb) => db.selectFrom("pets_vet_visit").selectAll();
export type VisitRow = Awaited<ReturnType<ReturnType<typeof visitQuery>["executeTakeFirstOrThrow"]>>;

const DAY = 1_440;

/** La cita de una visita programada: un día antes y, si tiene hora, también dos horas antes. */
export async function declareVisit(source: PetsSource, pet: PetRow, visit: Pick<VisitRow, "id" | "visitDate" | "startsAt">, again = false): Promise<void> {
  await declareReminder(
    source,
    {
      ref: refOf("vetVisit", visit.id),
      kind: REMINDER.visit,
      dedupeKey: visitKey(visit.id),
      titleKey: "pets.reminder.visit",
      titleParams: { pet: pet.name },
      ...(visit.startsAt === null ? { dueDate: visit.visitDate, leadTimes: [DAY] } : { dueAt: visit.startsAt, leadTimes: [DAY, 120] }),
      assigneeMemberIds: await activeCarers(source.db, pet),
    },
    again,
  );
}

/** «Volver el…» de una visita hecha. */
export async function declareFollowUp(source: PetsSource, pet: PetRow, visitId: string, dueDate: PlainDate, again = false): Promise<void> {
  await declareReminder(
    source,
    {
      ref: refOf("vetVisit", visitId),
      kind: REMINDER.followUp,
      dedupeKey: followUpKey(visitId),
      titleKey: "pets.reminder.followUp",
      titleParams: { pet: pet.name },
      dueDate,
      leadTimes: [7 * DAY, DAY],
      assigneeMemberIds: await activeCarers(source.db, pet),
    },
    again,
  );
}

/** Declara los avisos de pautas y de visitas de una mascota en casa. */
export async function syncHealthReminders(source: PetsSource, pet: PetRow): Promise<void> {
  await refreshCarePlans(source, pet);
  const visits = await visitQuery(source.db)
    .where("petId", "=", pet.id)
    .where((eb) => eb.or([eb("status", "=", "SCHEDULED"), eb.and([eb("status", "=", "COMPLETED"), eb("followUpDate", "is not", null)])]))
    .orderBy("id")
    .execute();
  // Una revisión solo se actualiza si sigue pendiente: una cerrada, o cancelada al irse la mascota, no vuelve sola.
  const pending = new Set((await pendingOfType(source.db, refOf("vetVisit", ""), visits.map((visit) => visit.id))).map((reminder) => reminder.dedupeKey));
  for (const visit of visits) {
    if (visit.status === "SCHEDULED") await declareVisit(source, pet, visit);
    else if (visit.followUpDate !== null && pending.has(followUpKey(visit.id))) await declareFollowUp(source, pet, visit.id, visit.followUpDate);
  }
}

/** Desactiva sus pautas, cancela sus visitas programadas y retira sus avisos. */
export async function stopHealth(source: PetsSource, petId: string): Promise<void> {
  const { db: tx, now } = source;
  await tx.updateTable("pets_care_plan").set({ isActive: false, updatedAt: now }).where("petId", "=", petId).where("isActive", "=", true).execute();
  await tx.updateTable("pets_vet_visit").set({ status: "CANCELLED", updatedAt: now }).where("petId", "=", petId).where("status", "=", "SCHEDULED").execute();
  const [plans, visits] = [await tx.selectFrom("pets_care_plan").select("id").where("petId", "=", petId).execute(), await tx.selectFrom("pets_vet_visit").select("id").where("petId", "=", petId).execute()];
  const refs = [
    ...(await pendingOfType(tx, refOf("carePlan", ""), plans.map((row) => row.id))),
    ...(await pendingOfType(tx, refOf("vetVisit", ""), visits.map((row) => row.id))),
  ].flatMap((reminder) => (reminder.ref === null ? [] : [reminder.ref]));
  for (const ref of refs) await cancelForFrom(source, ref);
}
