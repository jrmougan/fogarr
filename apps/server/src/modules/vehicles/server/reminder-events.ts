import { lastPolicy, pendingRecheck } from "@fogarr/module-vehicles/domain/obligations";
import { assumedKm } from "@fogarr/module-vehicles/domain/odometer-rules";
import type { EntityRef } from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { TenantDb } from "@/core/db";
import { emitFrom } from "@/core/events";
import type { EventDelivery, EventHandler } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { lockVehicle, refOf, type VehicleRow, type VehiclesSource } from "./common";
import { odometerPoints } from "./odometer-store";
import { itvKey, parseServiceKey, planQuery, refreshVehicle, REMINDER, serviceKey } from "./refresh";

// Un recordatorio de Vehículos se marcó como hecho desde el NÚCLEO, sin pasar por el formulario
// (apartado 9.2; RF-VEH-17 c y RF-VEH-35). Idempotente y sin orden: si el registro ya está al día, nada.

interface Completed {
  reminderId: string;
  ref?: EntityRef;
  kind: string;
  dedupeKey?: string;
  completedOn?: string;
  completedByMemberId?: string | null;
  origin?: "USER" | "MODULE" | "SYSTEM";
}

type Closing = Pick<EventDelivery, "householdId" | "db" | "now" | "occurredAt"> & { actor: Pick<EventDelivery["actor"], "kind"> };

/** El de un plan deja una intervención mínima, «pendiente de completar», que lo cumple. */
async function recordMinimal(delivery: Closing, payload: Completed): Promise<void> {
  const target = parseServiceKey(payload.dedupeKey);
  if (!target) return;
  const { householdId, db, now, occurredAt } = delivery;
  const found = await db.selectFrom("vehicles_service_plan").select("vehicleId").where("id", "=", target.planId).executeTakeFirst();
  if (!found) return;
  await db.transaction(async (tx) => {
    const vehicle = await lockVehicle(tx, found.vehicleId);
    const plan = await planQuery(tx).where("id", "=", target.planId).executeTakeFirst();
    // Otro ciclo: alguien registró ya la intervención, o cambió el plan.
    if (!plan || plan.cycleNumber !== target.cycleNumber) return;
    if (await tx.selectFrom("vehicles_service_record").select("id").where("sourceReminderId", "=", payload.reminderId).executeTakeFirst()) return;

    const { timezone } = await tx.selectFrom("core_household").select("timezone").executeTakeFirstOrThrow();
    const serviceDate = payload.completedOn ?? todayIn(timezone, occurredAt);
    const memberId = payload.completedByMemberId ?? null;
    const source: VehiclesSource = { householdId, db: tx, actor: { kind: delivery.actor.kind, memberId }, now };
    const id = createId();
    await tx
      .insertInto("vehicles_service_record")
      .values({
        id,
        vehicleId: vehicle.id,
        kind: "MAINTENANCE",
        serviceDate,
        // Los que marcaba ese día: nadie los ha leído, así que no crean lectura.
        odometerKm: vehicle.tracksOdometer ? assumedKm(await odometerPoints(tx, vehicle.id), serviceDate) : null,
        title: plan.title,
        needsReview: true,
        sourceReminderId: payload.reminderId,
        createdByMemberId: memberId,
        createdAt: now,
        updatedAt: now,
      })
      .execute();
    await tx.insertInto("vehicles_service_record_plan").values({ id: createId(), serviceRecordId: id, servicePlanId: plan.id, createdAt: now, updatedAt: now }).execute();
    // El ciclo termina aunque la «última vez» quede igual (marcado el mismo día del punto de partida): su
    // recordatorio ya está cerrado y sin ciclo nuevo no habría otro.
    await tx.updateTable("vehicles_service_plan").set({ cycleNumber: plan.cycleNumber + 1, reminderDueDate: null }).where("id", "=", plan.id).execute();
    await emitFrom(
      source,
      "vehicles.serviceRecord.recorded",
      { vehicleId: vehicle.id, serviceRecordId: id, kind: "MAINTENANCE", servicePlanIds: [plan.id] },
      { ref: refOf("serviceRecord", id), summaryParams: { title: plan.title, vehicle: vehicle.name } },
    );
    await refreshVehicle(source, vehicle.id);
  });
}

const PARENTS: Record<string, "vehicles_inspection" | "vehicles_tax_payment" | "vehicles_fine"> = { [REMINDER.recheck]: "vehicles_inspection", [REMINDER.tax]: "vehicles_tax_payment", [REMINDER.fine]: "vehicles_fine" };
type Missing = { vehicle: VehicleRow; what: "inspection" | "insurance" | "tax" | "fine"; ref: EntityRef };

/** Lo que sigue sin registrar, o `null` si ya se registró, se cambió la fecha o ya no hace falta. */
async function missingDetails(tx: TenantDb, { kind, ref, dedupeKey }: Completed): Promise<Missing | null> {
  const id = ref?.entityId;
  if (id === undefined) return null;
  const parent = PARENTS[kind] ?? "vehicles_insurance_policy";
  const vehicleId = kind === REMINDER.itv ? id : (await tx.selectFrom(parent).select("vehicleId").where("id", "=", id).executeTakeFirst())?.vehicleId;
  const vehicle = vehicleId === undefined ? undefined : await tx.selectFrom("vehicles_vehicle").selectAll().where("id", "=", vehicleId).executeTakeFirst();
  if (!vehicle || vehicle.archivedAt !== null) return null;
  if (kind === REMINDER.insurance) {
    const policies = await tx.selectFrom("vehicles_insurance_policy").select(["id", "startDate", "endDate"]).where("vehicleId", "=", vehicle.id).execute();
    return vehicle.hasInsurance && lastPolicy(policies)?.id === id ? { vehicle, what: "insurance", ref: refOf("insurancePolicy", id) } : null;
  }
  if (kind === REMINDER.tax) {
    const pending = await tx.selectFrom("vehicles_tax_payment").select("id").where("id", "=", id).where("paidOn", "is", null).executeTakeFirst();
    return pending && vehicle.hasTax && !vehicle.isTaxExempt ? { vehicle, what: "tax", ref: refOf("taxPayment", id) } : null;
  }
  if (kind === REMINDER.fine) {
    const pending = await tx.selectFrom("vehicles_fine").select("id").where("id", "=", id).where("status", "=", "PENDING").executeTakeFirst();
    return pending ? { vehicle, what: "fine", ref: refOf("fine", id) } : null;
  }
  if (!vehicle.hasInspection || vehicle.isInspectionExempt) return null;
  if (kind === REMINDER.itv) {
    return vehicle.nextInspectionDate !== null && dedupeKey === itvKey(vehicle.id, vehicle.nextInspectionDate) ? { vehicle, what: "inspection", ref: refOf("vehicle", vehicle.id) } : null;
  }
  const inspections = await tx.selectFrom("vehicles_inspection").select(["id", "inspectionDate", "result", "createdAt"]).where("vehicleId", "=", vehicle.id).execute();
  return pendingRecheck(inspections)?.id === id ? { vehicle, what: "inspection", ref: refOf("inspection", id) } : null;
}

/** De una ITV, un seguro, un impuesto o una multa no se puede inventar el resultado: se le piden los datos a quien lo marcó. */
async function askForDetails({ householdId, db, now }: EventDelivery, payload: Completed): Promise<void> {
  const memberId = payload.completedByMemberId;
  if (!memberId) return;
  await db.transaction(async (tx) => {
    const missing = await missingDetails(tx, payload);
    if (!missing) return;
    const text = `vehicles.notification.needsDetails.${missing.what}`;
    await notifyFrom(
      { householdId, db: tx, actorMemberId: null, now },
      {
        type: "vehicles.reminder.needsDetails",
        recipients: [memberId],
        titleKey: `${text}.title`,
        bodyKey: `${text}.body`,
        params: { vehicle: missing.vehicle.name },
        ref: missing.ref,
        dedupeKey: `vehicles:needsDetails:${payload.reminderId}`,
      },
    );
  });
}

const ASKS: readonly string[] = [REMINDER.itv, REMINDER.recheck, REMINDER.insurance, REMINDER.tax, REMINDER.fine];

export const onReminderCompleted: EventHandler = async (delivery) => {
  const payload = delivery.payload as Completed;
  // `MODULE`: el eco de lo que cierra el propio módulo desde sus formularios.
  if (payload.origin === "MODULE") return;
  if (payload.kind === REMINDER.service) await recordMinimal(delivery, payload);
  else if (ASKS.includes(payload.kind)) await askForDetails(delivery, payload);
};

/**
 * Avisos de planes marcados como hechos cuyo evento no llegó (el módulo estaba desactivado: el bus no lo
 * entrega). Sin esto su ciclo no acabaría nunca y el plan no volvería a avisar. Los omitidos no son una
 * intervención: esperan al ciclo siguiente.
 */
export async function absorbClosed({ householdId, db, now }: Pick<Closing, "householdId" | "db" | "now">): Promise<void> {
  const plans = await db.selectFrom("vehicles_service_plan").select(["id", "cycleNumber"]).orderBy("id").execute();
  if (plans.length === 0) return;
  const closed = await db
    .selectFrom("core_reminder")
    .select(["id", "kind", "dedupeKey", "completedAt", "completedOn", "completedByMemberId"])
    .where("dedupeKey", "in", plans.map((plan) => serviceKey(plan.id, plan.cycleNumber)))
    .where("status", "=", "DONE")
    .orderBy("id")
    .execute();
  for (const row of closed) {
    await recordMinimal(
      { householdId, db, now, occurredAt: row.completedAt ?? now, actor: { kind: "system" } },
      { reminderId: row.id, kind: row.kind, ...(row.dedupeKey === null ? {} : { dedupeKey: row.dedupeKey }), ...(row.completedOn === null ? {} : { completedOn: row.completedOn }), completedByMemberId: row.completedByMemberId },
    );
  }
}
