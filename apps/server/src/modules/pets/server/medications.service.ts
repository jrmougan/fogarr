import { hasCloseTimes, isPlannedDose, nextSequentialDose, isSequential, MIN_DOSE_GAP_MINUTES, type MedicationPlan } from "@fogarr/module-pets/domain/medication-schedule";
import type { Medication, MedicationDetail, UpdateMedicationInput } from "@fogarr/module-pets/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import { toPlainTime, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { emitFrom } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom, syncFrom } from "@/core/reminders";
import { canDeleteRecord, isCurrent, lockCurrentPet, readPet, refOf, requireDeleteRecord, sourceOf, todayOf, type PetRow, type PetsSource } from "./common";
import { lockMedication } from "./care-reminders";
import type { In, Out } from "./contract-types";
import { dosesOfDay, petsById, unconfirmedDoses } from "./day";
import { doseReminders, medicationQuery, settleDoses, type MedicationRow } from "./dose-reminders";
import { invalid, medicationNotActive, notFound, petNotActive } from "./errors";

// Medicación y tratamientos (RF-MAS-40, RF-MAS-41, RF-MAS-43 y RF-MAS-44). La dosis es texto de quien la
// escribe: aquí no se calcula ni se propone ninguna. Los avisos los pone al día `settleDoses`.

type MedicationEvent = "pets.medication.started" | "pets.medication.updated" | "pets.medication.finished" | "pets.medication.deleted";

/** El nombre de la mascota, nunca el del medicamento: la actividad la lee todo el hogar. */
export const emitMedication = (source: PetsSource, name: MedicationEvent, pet: PetRow, medicationId: string): Promise<void> =>
  emitFrom(
    { householdId: source.householdId, db: source.db, actor: source.actor, now: source.now },
    name,
    { petId: pet.id, medicationId },
    { ref: refOf("medication", medicationId), summaryParams: { pet: pet.name } },
  );

async function toMedications(ctx: HouseholdContext, db: TenantDb, rows: readonly MedicationRow[], pets: ReadonlyMap<string, PetRow>): Promise<Medication[]> {
  if (rows.length === 0) return [];
  const open = await doseReminders(db, rows.map((row) => row.id)).where("status", "in", ["PENDING", "UNCONFIRMED"]).orderBy("dueAt").execute();
  return rows.map((row) => {
    const own = open.filter((reminder) => reminder.refId === row.id);
    return {
      id: row.id,
      petId: row.petId,
      petName: pets.get(row.petId)?.name ?? "",
      name: row.name,
      reason: row.reason,
      dose: row.dose,
      route: row.route,
      schedule: row.schedule,
      timesOfDay: row.timesOfDay,
      intervalHours: row.intervalHours,
      intervalDays: row.intervalDays,
      startDate: row.startDate,
      firstDoseAt: row.firstDoseAt?.toISOString() ?? null,
      endDate: row.endDate,
      withFood: row.withFood,
      instructions: row.instructions,
      status: row.status,
      visitId: row.visitId,
      nextDoseAt: own.find((reminder) => reminder.status === "PENDING")?.dueAt?.toISOString() ?? null,
      unconfirmedCount: new Set(own.filter((reminder) => reminder.status === "UNCONFIRMED").map((reminder) => reminder.dueAt?.getTime())).size,
      createdByMemberId: row.createdByMemberId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      canUpdate: ctx.can("pets.health.update"),
      canDelete: canDeleteRecord(ctx, row.createdByMemberId),
    };
  });
}

/** La ficha, leída con la `db` de `ctx` (la transacción de quien acaba de escribir, si la hay). */
async function detailOf(ctx: HouseholdContext, medicationId: string): Promise<MedicationDetail> {
  const { db } = ctx;
  const row = await medicationQuery(db).where("id", "=", medicationId).executeTakeFirst();
  if (!row) throw notFound("Medicación");
  const pets = await petsById(db, row.petId);
  const [medication] = await toMedications(ctx, db, [row], pets);
  const unconfirmed = await unconfirmedDoses(db, { medicationId });
  // Cumplimiento (RF-MAS-44): de las tomas programadas que ya tocaban. Las de un rato en pausa o anteriores al
  // alta no eran previstas; las no programadas no cuentan. En «si hace falta» no hay previstas.
  let doses = db.selectFrom("pets_medication_dose").select((eb) => ["status", eb.fn.countAll<string>().as("count")]).where("medicationId", "=", medicationId);
  if (row.schedule !== "AS_NEEDED") doses = doses.where("scheduledAt", "is not", null);
  const counts = new Map((await doses.groupBy("status").execute()).map((item) => [item.status, Number(item.count)]));
  const late = await doseReminders(db, [medicationId]).where("status", "=", "PENDING").where("dueAt", "<=", ctx.now).execute();
  const given = counts.get("GIVEN") ?? 0;
  const skipped = counts.get("SKIPPED") ?? 0;
  return {
    ...(medication as Medication),
    today: await dosesOfDay(ctx, { date: todayOf(ctx), medicationId }, pets),
    unconfirmedDoses: unconfirmed,
    adherence: { given, skipped, unconfirmed: unconfirmed.length, planned: row.schedule === "AS_NEEDED" ? 0 : given + skipped + unconfirmed.length + late.length },
  };
}

// ---------------------------------------------------------------------------------------
// Pauta

const PLAN_FIELDS = ["schedule", "timesOfDay", "intervalHours", "intervalDays", "startDate", "firstDoseTime", "endDate"] as const satisfies readonly (keyof UpdateMedicationInput)[];

/**
 * La pauta pedida sobre la que había, comprobada entera (RF-MAS-40 c). Cada tipo lleva solo lo suyo: al
 * cambiar de tipo, lo del anterior se quita; enviar lo de otro tipo es un error.
 */
function resolvePlan(input: Pick<UpdateMedicationInput, (typeof PLAN_FIELDS)[number]>, current: MedicationPlan | null, today: PlainDate, timeZone: string): MedicationPlan {
  const schedule = input.schedule ?? current?.schedule ?? "AS_NEEDED";
  const kept = current?.schedule === schedule ? current : null;
  const startDate = input.startDate ?? current?.startDate ?? today;
  const endDate = input.endDate === undefined ? (current?.endDate ?? null) : input.endDate;
  if (endDate !== null && endDate < startDate) throw invalid("endDate", "El tratamiento no puede terminar antes de empezar");
  const only = (field: "timesOfDay" | "intervalHours" | "intervalDays" | "firstDoseTime", allowed: boolean) => {
    const value = input[field];
    if (!allowed && value != null && !(Array.isArray(value) && value.length === 0)) throw invalid(field, "No corresponde a este tipo de pauta");
  };
  const isInterval = schedule === "EVERY_N_HOURS" || schedule === "EVERY_N_DAYS";
  only("timesOfDay", schedule === "DAILY_TIMES");
  only("intervalHours", schedule === "EVERY_N_HOURS");
  only("intervalDays", schedule === "EVERY_N_DAYS");
  only("firstDoseTime", isInterval);

  const plan: MedicationPlan = { schedule, timesOfDay: [], intervalHours: null, intervalDays: null, startDate, endDate, firstDoseAt: null };
  if (schedule === "DAILY_TIMES") {
    const timesOfDay = [...(input.timesOfDay ?? kept?.timesOfDay ?? [])].sort();
    if (timesOfDay.length === 0) throw invalid("timesOfDay", "Indica al menos una hora");
    if (hasCloseTimes(timesOfDay)) throw invalid("timesOfDay", `Entre dos tomas tiene que haber al menos ${MIN_DOSE_GAP_MINUTES} minutos`);
    return { ...plan, timesOfDay };
  }
  if (!isInterval) return plan;
  const field = schedule === "EVERY_N_HOURS" ? "intervalHours" : "intervalDays";
  const interval = input[field] ?? kept?.[field] ?? null;
  if (input[field] === null || interval === null) throw invalid(field, "Indica cada cuánto toca");
  const previousTime = current?.firstDoseAt ? toPlainTime(current.firstDoseAt, timeZone) : null;
  const time = input.firstDoseTime ?? previousTime;
  if (input.firstDoseTime === null || time === null) throw invalid("firstDoseTime", "Indica la hora de la primera toma");
  // Sin tocar ni el día ni la hora, el ancla no se mueve.
  const anchored = current?.firstDoseAt && startDate === current.startDate && time === previousTime ? current.firstDoseAt : zonedInstant(startDate, time, timeZone);
  return { ...plan, [field]: interval, firstDoseAt: anchored };
}

async function assertVisit(tx: TenantDb, petId: string, visitId: string | null | undefined): Promise<void> {
  if (visitId == null) return;
  const visit = await tx.selectFrom("pets_vet_visit").select("id").where("id", "=", visitId).where("petId", "=", petId).executeTakeFirst();
  if (!visit) throw notFound("Visita");
}

// ---------------------------------------------------------------------------------------
// Servicio

export async function listMedications(ctx: HouseholdContext, input: In["medications"]["list"], _t: Translate): Promise<Out["medications"]["list"]> {
  requirePermission(ctx, "pets.health.read");
  if (input.petId !== undefined) await readPet(ctx, input.petId);
  let query = medicationQuery(ctx.db);
  if (input.petId !== undefined) query = query.where("petId", "=", input.petId);
  if (input.status !== undefined) query = query.where("status", "=", input.status);
  // Las que están en curso, delante (el enumerado empieza por ellas).
  const rows = await keysetPage(query, {
    table: "pets_medication",
    orderBy: [{ column: "status", direction: "asc" }, { column: "startDate", direction: "desc" }, { column: "id", direction: "desc" }],
    query: input as PageQuery,
  }).execute();
  const page = toPage(rows, input as PageQuery, (row) => row);
  return { items: await toMedications(ctx, ctx.db, page.items, await petsById(ctx.db, input.petId)), nextCursor: page.nextCursor };
}

export async function getMedication(ctx: HouseholdContext, input: In["medications"]["get"], _t: Translate): Promise<Out["medications"]["get"]> {
  requirePermission(ctx, "pets.health.read");
  return detailOf(ctx, input.medicationId);
}

export async function createMedication(ctx: HouseholdContext, input: In["medications"]["create"], _t: Translate): Promise<Out["medications"]["create"]> {
  requirePermission(ctx, "pets.health.create");
  return ctx.db.transaction(async (tx) => {
    const pet = await lockCurrentPet(tx, input.petId);
    const { timezone } = ctx.household;
    const plan = resolvePlan(input, null, todayOf(ctx), timezone);
    await assertVisit(tx, pet.id, input.visitId);
    const row = await tx
      .insertInto("pets_medication")
      .values({
        id: createId(),
        petId: pet.id,
        name: input.name,
        reason: input.reason ?? null,
        dose: input.dose ?? null,
        route: input.route ?? null,
        ...plan,
        timesOfDay: [...plan.timesOfDay],
        withFood: input.withFood ?? null,
        instructions: input.instructions ?? null,
        visitId: input.visitId ?? null,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const source = sourceOf(ctx, tx);
    await settleDoses(source, pet, row, timezone);
    await emitMedication(source, "pets.medication.started", pet, row.id);
    return detailOf({ ...ctx, db: tx }, row.id);
  });
}

const samePlan = (a: MedicationPlan, b: MedicationPlan): boolean =>
  a.schedule === b.schedule &&
  a.intervalHours === b.intervalHours &&
  a.intervalDays === b.intervalDays &&
  a.startDate === b.startDate &&
  a.endDate === b.endDate &&
  a.firstDoseAt?.getTime() === b.firstDoseAt?.getTime() &&
  [...a.timesOfDay].sort().join() === [...b.timesOfDay].sort().join();

export async function updateMedication(ctx: HouseholdContext, input: In["medications"]["update"], _t: Translate): Promise<Out["medications"]["update"]> {
  requirePermission(ctx, "pets.health.update");
  return ctx.db.transaction(async (tx) => {
    const { pet, medication } = await writable(tx, input.medicationId);
    const { timezone } = ctx.household;
    const wantsPlan = PLAN_FIELDS.some((field) => input[field] !== undefined);
    const plan = wantsPlan ? resolvePlan(input, medication, todayOf(ctx), timezone) : medication;
    const planChanged = wantsPlan && !samePlan(plan, medication);
    // La pauta de lo que ya terminó no vuelve a avisar: se corrigen sus textos, o se crea otra.
    if (planChanged && medication.status !== "ACTIVE" && medication.status !== "PAUSED") throw invalid(PLAN_FIELDS.find((field) => input[field] !== undefined) as string, "El tratamiento ya ha terminado: crea otro");
    if (input.visitId !== medication.visitId) await assertVisit(tx, pet.id, input.visitId);
    const { name, reason, dose, route, withFood, instructions, visitId } = input;
    const texts = Object.fromEntries(Object.entries({ name, reason, dose, route, withFood, instructions, visitId }).filter(([key, value]) => value !== undefined && medication[key as keyof MedicationRow] !== value));
    if (planChanged || Object.keys(texts).length > 0) {
      // La próxima de una en una se conserva si sigue tocando; si no, la primera de la pauta nueva desde ahora.
      const next = !planChanged
        ? medication.nextDoseAt
        : medication.status !== "ACTIVE" || !isSequential(plan, timezone)
          ? null
          : medication.nextDoseAt !== null && isPlannedDose(plan, medication.nextDoseAt, timezone)
            ? medication.nextDoseAt
            : nextSequentialDose(plan, ctx.now, timezone);
      const { schedule, timesOfDay, intervalHours, intervalDays, startDate, endDate, firstDoseAt } = plan;
      const row = await tx
        .updateTable("pets_medication")
        .set({ ...texts, schedule, timesOfDay: [...timesOfDay], intervalHours, intervalDays, startDate, endDate, firstDoseAt, nextDoseAt: next, updatedAt: ctx.now })
        .where("id", "=", medication.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      const source = sourceOf(ctx, tx);
      await settleDoses(source, pet, row, timezone);
      await emitMedication(source, "pets.medication.updated", pet, row.id);
    }
    return detailOf({ ...ctx, db: tx }, medication.id);
  });
}

async function writable(tx: TenantDb, medicationId: string): Promise<{ pet: PetRow; medication: MedicationRow }> {
  const locked = await lockMedication(tx, medicationId);
  if (!locked) throw notFound("Medicación");
  return locked;
}

export async function removeMedication(ctx: HouseholdContext, input: In["medications"]["remove"], _t: Translate): Promise<Out["medications"]["remove"]> {
  requirePermission(ctx, "pets.health.delete");
  return ctx.db.transaction(async (tx) => {
    const { pet, medication } = await writable(tx, input.medicationId);
    requireDeleteRecord(ctx, medication.createdByMemberId);
    const source = sourceOf(ctx, tx);
    // También las que estaban sin confirmar: ya no hay de qué.
    await cancelForFrom(source, refOf("medication", medication.id));
    await tx.deleteFrom("pets_medication").where("id", "=", medication.id).execute();
    await emitMedication(source, "pets.medication.deleted", pet, medication.id);
    return { id: medication.id, deleted: true as const };
  });
}

export async function pauseMedication(ctx: HouseholdContext, input: In["medications"]["pause"], _t: Translate): Promise<Out["medications"]["pause"]> {
  return changeStatus(ctx, input.medicationId, ["ACTIVE"], "PAUSED");
}

export async function finishMedication(ctx: HouseholdContext, input: In["medications"]["finish"], _t: Translate): Promise<Out["medications"]["finish"]> {
  return changeStatus(ctx, input.medicationId, ["ACTIVE", "PAUSED"], "COMPLETED");
}

/** Pausar o terminar: lo que no ha llegado se retira; lo que llegó y nadie marcó queda sin confirmar (RF-MAS-43 a). */
async function changeStatus(ctx: HouseholdContext, medicationId: string, from: readonly MedicationRow["status"][], status: "PAUSED" | "COMPLETED"): Promise<MedicationDetail> {
  requirePermission(ctx, "pets.health.update");
  return ctx.db.transaction(async (tx) => {
    const { pet, medication } = await writable(tx, medicationId);
    if (!from.includes(medication.status)) throw medicationNotActive();
    await tx.updateTable("pets_medication").set({ status, nextDoseAt: null, updatedAt: ctx.now }).where("id", "=", medication.id).execute();
    const source = sourceOf(ctx, tx);
    await syncFrom(source, refOf("medication", medication.id), []);
    await emitMedication(source, status === "COMPLETED" ? "pets.medication.finished" : "pets.medication.updated", pet, medication.id);
    return detailOf({ ...ctx, db: tx }, medication.id);
  });
}

export async function resumeMedication(ctx: HouseholdContext, input: In["medications"]["resume"], _t: Translate): Promise<Out["medications"]["resume"]> {
  requirePermission(ctx, "pets.health.update");
  return ctx.db.transaction(async (tx) => {
    const { pet, medication } = await writable(tx, input.medicationId);
    if (medication.status !== "PAUSED" || (medication.endDate !== null && medication.endDate < todayOf(ctx))) throw medicationNotActive();
    if (!isCurrent(pet)) throw petNotActive();
    // Sin `nextDoseAt`: `settleDoses` sigue desde la primera que toque a partir de ahora.
    const row = await tx.updateTable("pets_medication").set({ status: "ACTIVE", nextDoseAt: null, updatedAt: ctx.now }).where("id", "=", medication.id).returningAll().executeTakeFirstOrThrow();
    const source = sourceOf(ctx, tx);
    await settleDoses(source, pet, row, ctx.household.timezone);
    await emitMedication(source, "pets.medication.updated", pet, row.id);
    return detailOf({ ...ctx, db: tx }, row.id);
  });
}
