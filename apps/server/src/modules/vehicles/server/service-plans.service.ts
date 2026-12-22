import { assumedKm, currentOdometer, odometerScale } from "@fogarr/module-vehicles/domain/odometer-rules";
import type { CreateVehicleInput, ServicePlan } from "@fogarr/module-vehicles/domain/types";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { canDeleteRecord, canUpdateRecord, readVehicle, refOf, requireDeleteRecord, sourceOf, todayOf, writableVehicle, type VehicleRow } from "./common";
import type { In, Out } from "./contract-types";
import { byUrgency } from "./dues";
import { invalid, notFound, planRequiresOdometer, sectionDisabled } from "./errors";
import { odometerPoints } from "./odometer-store";
import { changedFields, doneDay } from "./record-support";
import { duesOfPlan, measureVehicle, planQuery, refreshVehicle, type PlanRow } from "./refresh";
import { readSettings } from "./read-settings";

// Planes de mantenimiento (RF-VEH-13 y RF-VEH-14). La «última vez» no se escribe aquí: la deduce
// `refreshVehicle` del punto de partida y de las intervenciones.

async function toPlans(ctx: HouseholdContext, vehicle: VehicleRow, rows: readonly PlanRow[]): Promise<ServicePlan[]> {
  if (rows.length === 0) return [];
  const { db } = ctx;
  const [points, settings, fulfilments] = await Promise.all([
    odometerPoints(db, vehicle.id),
    readSettings(db),
    db
      .selectFrom("vehicles_service_record_plan")
      .innerJoin("vehicles_service_record", "vehicles_service_record.id", "vehicles_service_record_plan.serviceRecordId")
      .select(["vehicles_service_record_plan.servicePlanId as planId", "vehicles_service_record.id", "vehicles_service_record.serviceDate as date", "vehicles_service_record.odometerKm as km"])
      .where("vehicles_service_record_plan.servicePlanId", "in", rows.map((row) => row.id))
      .orderBy("vehicles_service_record.createdAt", "desc")
      .orderBy("vehicles_service_record.id", "desc")
      .execute(),
  ]);
  const measure = measureVehicle(vehicle, points, settings, todayOf(ctx));
  const scale = odometerScale(points);
  const archived = vehicle.archivedAt !== null;
  return rows.map((row) => {
    const due = duesOfPlan(row, measure);
    const alive = row.isActive && !archived;
    return {
      id: row.id,
      vehicleId: row.vehicleId,
      title: row.title,
      intervalKm: row.intervalKm,
      intervalMonths: row.intervalMonths,
      lastDoneDate: row.lastDoneDate,
      lastDoneOdometerKm: row.lastDoneOdometerKm,
      isBaselineEstimated: row.isBaselineEstimated,
      lastServiceRecordId: fulfilments.find((item) => item.planId === row.id && item.date === row.lastDoneDate && item.km === row.lastDoneOdometerKm)?.id ?? null,
      isActive: row.isActive,
      notes: row.notes,
      nextDueOdometerKm: due.nextDueTotalKm === null ? null : scale.toCurrentShown(due.nextDueTotalKm),
      nextDueDate: due.nextDueDate,
      estimatedKmDueDate: due.estimatedKmDueDate,
      effectiveDueDate: due.effectiveDueDate,
      remainingKm: due.remainingKm,
      status: alive ? due.status : "OK",
      needsReadings: alive && vehicle.tracksOdometer && row.intervalKm !== null && due.effectiveDueDate === null,
      createdByMemberId: row.createdByMemberId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      canUpdate: !archived && canUpdateRecord(ctx),
      canDelete: !archived && canDeleteRecord(ctx, row),
    };
  });
}

/** El plan recién escrito, con lo que `refreshVehicle` haya deducido. */
async function planView(ctx: HouseholdContext, tx: TenantDb, vehicleId: string, id: string): Promise<ServicePlan> {
  const inTx = { ...ctx, db: tx };
  const [plan] = await toPlans(inTx, await readVehicle(inTx, vehicleId), [await planQuery(tx).where("id", "=", id).executeTakeFirstOrThrow()]);
  return plan as ServicePlan;
}

export async function listPlans(ctx: HouseholdContext, input: In["servicePlans"]["list"], _t: Translate): Promise<Out["servicePlans"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  const plans = await toPlans(ctx, vehicle, await planQuery(ctx.db).where("vehicleId", "=", vehicle.id).orderBy("title").orderBy("id").execute());
  const urgency = (plan: ServicePlan) => ({ id: plan.id, kind: "SERVICE", vehicleId: plan.vehicleId, vehicleName: vehicle.name, title: plan.title, status: plan.status, dueDate: plan.effectiveDueDate, isEstimated: false, dueOdometerKm: null, remainingKm: plan.remainingKm, path: "" });
  // Los desactivados, al final.
  return { items: plans.sort((a, b) => Number(b.isActive) - Number(a.isActive) || byUrgency(urgency(a), urgency(b))) };
}

interface BaselineInput {
  intervalKm: number | null;
  baselineDate: PlainDate | undefined;
  baselineOdometerKm: number | null | undefined;
}
/** Punto de partida (RF-VEH-13 c): lo que no se dice se supone, y entonces es «estimado». */
async function resolveBaseline(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, input: BaselineInput) {
  const { intervalKm } = input;
  if (intervalKm !== null && !vehicle.tracksOdometer) throw planRequiresOdometer();
  if (input.baselineOdometerKm != null && !vehicle.tracksOdometer) throw sectionDisabled();
  const baselineDate = doneDay(ctx, input.baselineDate, "baselineDate");
  let km = input.baselineOdometerKm ?? null;
  const assumed = intervalKm !== null && km === null;
  if (assumed) {
    const points = await odometerPoints(tx, vehicle.id);
    km = input.baselineDate === undefined ? (currentOdometer(points)?.km ?? null) : assumedKm(points, baselineDate);
    if (km === null) throw planRequiresOdometer();
  }
  return { baselineDate, baselineOdometerKm: km, isBaselineEstimated: input.baselineDate === undefined || assumed };
}

const requireInterval = (intervalKm: number | null, intervalMonths: number | null) => {
  if (intervalKm === null && intervalMonths === null) throw invalid("intervalMonths", "Indica cada cuántos kilómetros o cada cuántos meses");
};

type PlanInput = NonNullable<CreateVehicleInput["plans"]>[number];
/** Un plan nuevo del vehículo, ya bloqueado y con sus lecturas escritas. Falta `refreshVehicle`. */
export async function insertPlan(ctx: HouseholdContext, tx: TenantDb, vehicle: VehicleRow, input: PlanInput): Promise<string> {
  const intervalKm = input.intervalKm ?? null;
  const intervalMonths = input.intervalMonths ?? null;
  requireInterval(intervalKm, intervalMonths);
  const baseline = await resolveBaseline(ctx, tx, vehicle, { intervalKm, baselineDate: input.baselineDate, baselineOdometerKm: input.baselineOdometerKm });
  const id = createId();
  await tx
    .insertInto("vehicles_service_plan")
    .values({
      id,
      vehicleId: vehicle.id,
      title: input.title,
      intervalKm,
      intervalMonths,
      ...baseline,
      lastDoneDate: baseline.baselineDate,
      lastDoneOdometerKm: baseline.baselineOdometerKm,
      notes: input.notes ?? null,
      createdByMemberId: ctx.member.id,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .execute();
  await emit(ctx, "vehicles.servicePlan.created", { vehicleId: vehicle.id, servicePlanId: id }, { tx, ref: refOf("servicePlan", id), summaryParams: { title: input.title, vehicle: vehicle.name } });
  return id;
}

export async function createPlan(ctx: HouseholdContext, input: In["servicePlans"]["create"], _t: Translate): Promise<Out["servicePlans"]["create"]> {
  requirePermission(ctx, "vehicles.record.create");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const id = await insertPlan(ctx, tx, vehicle, input);
    await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
    return planView(ctx, tx, vehicle.id, id);
  });
}

async function planOf(tx: TenantDb, vehicleId: string, id: string): Promise<PlanRow> {
  const row = await planQuery(tx).where("id", "=", id).where("vehicleId", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Plan");
  return row;
}

/**
 * Cambia un plan. Otro intervalo, otro punto de partida o reactivarlo empiezan un ciclo: si el de
 * ahora ya se marcó o se omitió, vuelve a tener recordatorio. Cambiar solo el título o las notas, no.
 */
export async function updatePlan(ctx: HouseholdContext, input: In["servicePlans"]["update"], _t: Translate): Promise<Out["servicePlans"]["update"]> {
  requirePermission(ctx, "vehicles.record.update");
  return ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await planOf(tx, vehicle.id, input.servicePlanId);
    const intervalKm = input.intervalKm === undefined ? row.intervalKm : input.intervalKm;
    const intervalMonths = input.intervalMonths === undefined ? row.intervalMonths : input.intervalMonths;
    requireInterval(intervalKm, intervalMonths);

    let baseline = { baselineDate: row.baselineDate, baselineOdometerKm: row.baselineOdometerKm, isBaselineEstimated: row.isBaselineEstimated };
    const sentDate = input.baselineDate !== undefined && input.baselineDate !== row.baselineDate;
    const sentKm = input.baselineOdometerKm !== undefined && input.baselineOdometerKm !== row.baselineOdometerKm;
    if (sentDate || sentKm || (intervalKm !== null && (intervalKm !== row.intervalKm || row.baselineOdometerKm === null))) {
      // Unos kilómetros supuestos eran los de la fecha anterior: con otra, se vuelven a suponer.
      const storedKm = row.isBaselineEstimated && sentDate ? null : row.baselineOdometerKm;
      const km = input.baselineOdometerKm === undefined ? storedKm : input.baselineOdometerKm;
      const resolved = await resolveBaseline(ctx, tx, vehicle, { intervalKm, baselineDate: input.baselineDate ?? row.baselineDate, baselineOdometerKm: km });
      // Sigue siendo una suposición mientras nadie diga cuándo fue; con los kilómetros solo no basta.
      baseline = { ...resolved, isBaselineEstimated: resolved.isBaselineEstimated || (row.isBaselineEstimated && input.baselineDate === undefined) };
    }
    const wanted = { title: input.title ?? row.title, intervalKm, intervalMonths, ...baseline, isActive: input.isActive ?? row.isActive, notes: input.notes === undefined ? row.notes : input.notes };
    const changes = changedFields(row, wanted);
    if (Object.keys(changes).length > 0) {
      const restarts = ["intervalKm", "intervalMonths", "baselineDate", "baselineOdometerKm"].some((key) => key in changes) || (wanted.isActive && !row.isActive);
      await tx
        .updateTable("vehicles_service_plan")
        .set({ ...changes, ...(restarts ? { cycleNumber: row.cycleNumber + 1, reminderDueDate: null } : {}), updatedAt: ctx.now })
        .where("id", "=", row.id)
        .execute();
      await emit(ctx, "vehicles.servicePlan.updated", { vehicleId: vehicle.id, servicePlanId: row.id }, { tx, ref: refOf("servicePlan", row.id), summaryParams: { title: wanted.title, vehicle: vehicle.name } });
      await refreshVehicle(sourceOf(ctx, tx), vehicle.id);
    }
    return planView(ctx, tx, vehicle.id, row.id);
  });
}

/** Borra un plan y cancela su aviso. Las intervenciones que lo cumplieron se conservan, sin él. */
export async function removePlan(ctx: HouseholdContext, input: In["servicePlans"]["remove"], _t: Translate): Promise<Out["servicePlans"]["remove"]> {
  requirePermission(ctx, "vehicles.record.delete");
  await ctx.db.transaction(async (tx) => {
    const vehicle = await writableVehicle(tx, input.vehicleId);
    const row = await planOf(tx, vehicle.id, input.servicePlanId);
    requireDeleteRecord(ctx, row);
    const source = sourceOf(ctx, tx);
    const ref = refOf("servicePlan", row.id);
    await tx.deleteFrom("vehicles_service_plan").where("id", "=", row.id).execute();
    await emit(ctx, "vehicles.servicePlan.deleted", { vehicleId: vehicle.id, servicePlanId: row.id }, { tx, ref, summaryParams: { title: row.title, vehicle: vehicle.name } });
    await cancelForFrom(source, ref);
    await refreshVehicle(source, vehicle.id);
  });
  return { id: input.servicePlanId, deleted: true };
}
