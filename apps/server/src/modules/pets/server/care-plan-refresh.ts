import { carePlanDue, type CarePlanRecord } from "@fogarr/module-pets/domain/care-plan-schedule";
import { todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { isCurrent, refOf, timezoneOf, type PetRow, type PetsSource } from "./common";
import { activeCarers, closeReminder, declareReminder } from "./declare-reminder";
import { carePlanKey, REMINDER } from "./reminder-keys";

// La última vez y la próxima fecha de cada pauta, y su recordatorio (RF-MAS-30 y RF-MAS-31). Se deducen
// SIEMPRE de todos sus registros, así que corregir uno, borrarlo o apuntarlo tarde no necesita código
// propio. Idempotente: sin cambios no escribe nada y no repite avisos. Con la mascota ya bloqueada.

export const planQuery = (db: TenantDb) => db.selectFrom("pets_care_plan").selectAll();
export type PlanRow = Awaited<ReturnType<ReturnType<typeof planQuery>["executeTakeFirstOrThrow"]>>;

export interface PlanChange {
  /** Registro que se acaba de enlazar a una pauta: si es el último, la cumple. */
  recorded?: { carePlanId: string; doneOn: PlainDate } | undefined;
  /** Pauta de la que se acaba de soltar un registro (borrado o enlazado a otra). */
  released?: string | undefined;
  /** Pauta que se acaba de reactivar: vuelve a avisar aunque su aviso se cerrase. */
  reactivated?: string | undefined;
}

/** Los registros que cumplen cada pauta, con una lectura por tabla. */
async function recordsOf(db: TenantDb, planIds: string[]): Promise<Map<string, CarePlanRecord[]>> {
  const result = new Map<string, CarePlanRecord[]>(planIds.map((id) => [id, []]));
  const [vaccinations, dewormings, visits] = await Promise.all([
    db.selectFrom("pets_vaccination").select(["carePlanId", "administeredOn as doneOn", "validUntilDate as validUntil"]).where("carePlanId", "in", planIds).execute(),
    db.selectFrom("pets_deworming").select(["carePlanId", "administeredOn as doneOn", "protectedUntilDate as validUntil"]).where("carePlanId", "in", planIds).execute(),
    db.selectFrom("pets_vet_visit").select(["carePlanId", "visitDate as doneOn"]).where("carePlanId", "in", planIds).where("status", "=", "COMPLETED").execute(),
  ]);
  for (const { carePlanId, ...record } of [...vaccinations, ...dewormings, ...visits.map((visit) => ({ ...visit, validUntil: null }))]) result.get(carePlanId ?? "")?.push(record);
  return result;
}

/** La fecha a mano que dio por cumplida el único registro, ahora borrado: sin recuperarla se perdería el plazo. */
async function dateBefore(tx: TenantDb, plan: PlanRow): Promise<PlainDate | null> {
  const closed = await tx
    .selectFrom("core_reminder")
    .select("dueDate")
    .where("refModule", "=", "pets")
    .where("refType", "=", "carePlan")
    .where("refId", "=", plan.id)
    .where("status", "=", "DONE")
    .$if(plan.nextDueDate !== null, (query) => query.where("dueDate", "!=", plan.nextDueDate))
    .orderBy("completedAt", "desc")
    .limit(1)
    .executeTakeFirst();
  return closed?.dueDate ?? null;
}

/** Pone al día las pautas de una mascota. Devuelve la próxima fecha de cada una. */
export async function refreshCarePlans(source: PetsSource, pet: PetRow, change: PlanChange = {}): Promise<Map<string, PlainDate | null>> {
  const { db: tx, now } = source;
  const plans = await planQuery(tx).where("petId", "=", pet.id).orderBy("id").execute();
  const next = new Map<string, PlainDate | null>();
  if (plans.length === 0) return next;
  const records = await recordsOf(tx, plans.map((plan) => plan.id));
  const today = todayIn(await timezoneOf(tx), now);
  const assigneeMemberIds = await activeCarers(tx, pet);

  for (const plan of plans) {
    const own = records.get(plan.id) ?? [];
    let manualDueDate = plan.manualDueDate;
    const doneOn = change.recorded?.carePlanId === plan.id ? change.recorded.doneOn : null;
    // Uno antiguo no cumple nada: la pauta ya tenía una vez posterior.
    let fulfilled = doneOn !== null && (plan.lastDoneOn === null || doneOn >= plan.lastDoneOn);
    if (fulfilled && manualDueDate !== null) {
      const computed = carePlanDue({ ...plan, manualDueDate: null }, own).nextDueDate;
      // Al meter el historial en una pauta sin última vez, lo que ya caducó no quita la fecha puesta a mano.
      if (plan.lastDoneOn === null && computed !== null && computed < today && computed < manualDueDate) fulfilled = false;
      else manualDueDate = null;
    }
    let due = carePlanDue({ ...plan, manualDueDate }, own);
    if (change.released === plan.id && due.nextDueDate === null) {
      manualDueDate = await dateBefore(tx, plan);
      due = carePlanDue({ ...plan, manualDueDate }, own);
    }
    next.set(plan.id, due.nextDueDate);
    if (due.lastDoneOn !== plan.lastDoneOn || due.nextDueDate !== plan.nextDueDate || manualDueDate !== plan.manualDueDate) {
      await tx.updateTable("pets_care_plan").set({ ...due, manualDueDate, updatedAt: now }).where("id", "=", plan.id).execute();
    }

    const key = carePlanKey(plan.id);
    if (fulfilled && doneOn !== null) await closeReminder(source, key, doneOn);
    if (due.nextDueDate === null || !plan.isActive || !isCurrent(pet)) {
      await closeReminder(source, key, null);
      continue;
    }
    await declareReminder(
      source,
      {
        ref: refOf("carePlan", plan.id),
        kind: REMINDER.carePlan,
        dedupeKey: key,
        titleKey: "pets.reminder.carePlan",
        titleParams: { pet: pet.name, plan: plan.name },
        dueDate: due.nextDueDate,
        leadTimes: plan.leadTimeDays.map((days) => days * 1_440),
        assigneeMemberIds,
      },
      fulfilled || due.nextDueDate !== plan.nextDueDate || change.reactivated === plan.id,
    );
  }
  return next;
}
