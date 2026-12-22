import { toPlainDate, todayIn, toPlainTime, zonedInstant } from "@fogarr/core/lib/dates";
import { forEachHousehold, type HouseholdJobScope } from "@/core/jobs";
import { logger, type JobHandler } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { lockSeries } from "@/core/reminders";
import { lockCareTask, lockMedication, settleShared } from "./care-reminders";
import { refOf, type PetsSource } from "./common";
import { activeCarers } from "./declare-reminder";
import { doseReminders, medicationQuery } from "./dose-reminders";
import { absorbDose } from "./doses.service";
import { emitMedication } from "./medications.service";
import { releaseDeparted } from "./member-events";
import { absorbRoutine } from "./care-logs.service";
import { parseRoutineKey } from "./reminder-keys";
import { refreshPet } from "./reminders-sync";
import { routineReminders } from "./routine-reminders";

// El repaso diario (apartado 9.3): termina los tratamientos que han pasado su fecha de fin y deja los avisos
// de todas las mascotas y rutinas como deben estar. Todo es idempotente: sin nada que corregir no escribe.
// Cada mascota va en su transacción y falla por separado.

const DAY_MS = 86_400_000;
/** Lo cerrado justo antes de desactivar el módulo tampoco llegó a entregarse. */
const BEFORE_DISABLING_MS = 3_600_000;

export const sweepMedications: JobHandler = async (_payload, run) => {
  await forEachHousehold("pets", { now: run.now, signal: run.signal }, async (scope) => {
    const failures: unknown[] = [];
    const attempt = async (work: () => Promise<void>) => {
      try {
        await work();
      } catch (error) {
        failures.push(error);
        logger.error({ job: "pets.medication.sweep", householdId: scope.householdId, err: error instanceof Error ? error.message : String(error) }, "repaso de mascotas fallido");
      }
    };
    await sweepHousehold(scope, attempt);
    if (failures.length > 0) throw new Error(`${failures.length} repasos de mascotas fallidos`);
  });
};

async function sweepHousehold(scope: HouseholdJobScope, attempt: (work: () => Promise<void>) => Promise<void>): Promise<void> {
  const { db, householdId, actor, now } = scope;
  const { timezone } = scope.household;
  const inside = (work: (source: PetsSource) => Promise<void>) => attempt(() => db.transaction((tx) => work({ householdId, db: tx, actor, now })));

  await attempt(() => releaseDeparted({ householdId, db, actor, now }));

  // Antes de terminar nada, lo que se marcó desde el núcleo y no llegó aquí.
  await attempt(() => absorbClosed(scope, inside));

  const today = todayIn(timezone, now);
  const expired = await db.selectFrom("pets_medication").select("id").where("status", "in", ["ACTIVE", "PAUSED"]).where("endDate", "<", today).orderBy("id").execute();
  for (const { id } of expired) await inside((source) => finishExpired(source, id, today));

  const pets = await db.selectFrom("pets_pet").select("id").where("status", "in", ["ACTIVE", "LOST"]).orderBy("id").execute();
  for (const { id } of pets) await inside((source) => refreshPet(source, id));
  await inside((source) => settleShared(source, timezone));
}

/**
 * Pasada su fecha de fin, el tratamiento termina (RF-MAS-43 b). Su última toma, si llegó y nadie la ha
 * marcado, sigue pendiente hasta su margen: la deja sin confirmar el núcleo, con su aviso (RF-MAS-46 a y d).
 * Después de ella no hay más: su serie acaba con el tratamiento.
 */
async function finishExpired(source: PetsSource, medicationId: string, today: string): Promise<void> {
  const { db: tx, householdId, now } = source;
  const locked = await lockMedication(tx, medicationId);
  if (!locked) return;
  const { pet, medication } = locked;
  if ((medication.status !== "ACTIVE" && medication.status !== "PAUSED") || medication.endDate === null || medication.endDate >= today) return;
  await tx.updateTable("pets_medication").set({ status: "COMPLETED", nextDoseAt: null, updatedAt: now }).where("id", "=", medication.id).execute();
  await emitMedication(source, "pets.medication.finished", pet, medication.id);
  const carers = await activeCarers(tx, pet);
  await notifyFrom(
    { householdId, db: tx, actorMemberId: null, now },
    {
      type: "pets.medication.finished",
      recipients: carers.length > 0 ? carers : "all",
      titleKey: "pets.notification.medicationFinished.title",
      bodyKey: "pets.notification.medicationFinished.body",
      params: { pet: pet.name, medication: medication.name },
      ref: refOf("medication", medication.id),
      dedupeKey: `pets:medication:${medication.id}:finished`,
    },
  );
}

/** Lo marcado u omitido desde el núcleo cuyo evento no llegó (el módulo se desactivó antes de procesarlo). */
async function absorbClosed({ db, now, household }: HouseholdJobScope, inside: (work: (source: PetsSource) => Promise<void>) => Promise<void>): Promise<void> {
  // De una toma basta su estado: desmarcarla la devuelve a sin confirmar, así que cerrada y sin fila es que falta.
  const medications = await medicationQuery(db).where("status", "<>", "CANCELLED").execute();
  const closed = await doseReminders(db, medications.map((row) => row.id)).where("status", "in", ["DONE", "SKIPPED"]).execute();
  const rows = closed.length === 0 ? [] : await db.selectFrom("pets_medication_dose").select(["medicationId", "scheduledAt"]).where("scheduledAt", "is not", null).execute();
  const known = new Set(rows.map((row) => `${row.medicationId}|${row.scheduledAt?.getTime()}`));
  for (const missing of closed.filter((row) => !known.has(`${row.refId}|${row.dueAt?.getTime()}`))) {
    await inside(async (source) => {
      const locked = await lockMedication(source.db, missing.refId as string);
      if (!locked) return;
      await lockSeries(source.db);
      const reminder = await doseReminders(source.db, [locked.medication.id]).where("id", "=", missing.id).executeTakeFirst();
      if (reminder) await absorbDose(source, locked.medication, reminder);
    });
  }

  // De una rutina, no: desmarcarla no reabre el recordatorio. Solo se mira lo cerrado mientras el módulo
  // estuvo desactivado, en el primer repaso tras volver a activarlo.
  const state = await db.selectFrom("core_household_module").select(["enabledAt", "disabledAt"]).where("moduleId", "=", "pets").executeTakeFirst();
  const { enabledAt = null, disabledAt = null } = state ?? {};
  if (enabledAt === null || disabledAt === null || enabledAt <= disabledAt || now.getTime() - enabledAt.getTime() > DAY_MS) return;
  const tasks = await db.selectFrom("pets_care_task").select("id").execute();
  const missed = await routineReminders(db, tasks.map((row) => row.id))
    .where("status", "in", ["DONE", "SKIPPED"])
    .where("completedByMemberId", "is not", null)
    .where("completedAt", ">=", new Date(disabledAt.getTime() - BEFORE_DISABLING_MS))
    .where("completedAt", "<=", enabledAt)
    .execute();
  for (const { id, refId } of missed) {
    await inside(async (source) => {
      const locked = await lockCareTask(source.db, refId as string);
      const reminder = locked && (await routineReminders(source.db, [locked.task.id]).where("id", "=", id).executeTakeFirst());
      if (!locked || !reminder?.dueAt) return;
      await absorbRoutine(source, locked.task, reminder, parseRoutineKey(reminder.dedupeKey)?.slot ?? slotAt(locked.task.timesOfDay, reminder.dueAt, household.timezone), household.timezone);
    });
  }
}

/** La hora de una rutina a la que corresponde un vencimiento: el cierre deja libre la clave que la decía. */
function slotAt(times: readonly string[], dueAt: Date, timeZone: string): string {
  const date = toPlainDate(dueAt, timeZone);
  return times.find((time) => zonedInstant(date, time, timeZone).getTime() === dueAt.getTime()) ?? toPlainTime(dueAt, timeZone);
}
