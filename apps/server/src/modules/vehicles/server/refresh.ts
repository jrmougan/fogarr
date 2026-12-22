import { countryProfile } from "@fogarr/module-vehicles/domain/country-profiles/index";
import { lastPolicy, latestFavorable, pendingRecheck } from "@fogarr/module-vehicles/domain/obligations";
import { assumedKm, currentOdometer, estimateUsage, odometerScale, type OdometerPoint, type UsageEstimate } from "@fogarr/module-vehicles/domain/odometer-rules";
import { lastDoneOf, planDue, planReminderDate, type DueContext, type PlanDue } from "@fogarr/module-vehicles/domain/service-intervals";
import type { VehiclesSettings } from "@fogarr/module-vehicles/domain/settings";
import type { EntityRef } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { cancelByKeyFrom, completeFrom, pendingOfType, upsertFrom, type ReminderInput, type ReminderRecord } from "@/core/reminders";
import { lockIfExists, refOf, type VehicleRow, type VehiclesSource } from "./common";
import { odometerPoints, storeCurrentOdometer } from "./odometer-store";
import { readSettings } from "./read-settings";

// Lo que se DEDUCE de los registros de un vehículo: sus kilómetros actuales, la última vez de cada
// plan y sus recordatorios (apartado 8.2; RF-VEH-17, RF-VEH-34 y RF-VEH-36). `refreshVehicle` lo deja
// todo como dicen los registros de AHORA, así que corregir uno, borrarlo o apuntarlo tarde no necesita
// código propio. Es idempotente: sin cambios no escribe nada y no repite avisos.
//
// La llama toda escritura del módulo, al final y con el vehículo bloqueado, y el trabajo diario.

export const REMINDER = { itv: "vehicles.itv", recheck: "vehicles.itvRecheck", insurance: "vehicles.insurance", service: "vehicles.service", tax: "vehicles.tax", fine: "vehicles.fine" } as const;

export const itvKey = (vehicleId: string, date: PlainDate) => `vehicles:itv:${vehicleId}:${date}`;
export const recheckKey = (inspectionId: string) => `vehicles:itvRecheck:${inspectionId}`;
export const insuranceKey = (policyId: string) => `vehicles:insurance:${policyId}`;
export const taxKey = (taxPaymentId: string) => `vehicles:tax:${taxPaymentId}`;
export const fineKey = (fineId: string) => `vehicles:fine:${fineId}`;
export const serviceKey = (planId: string, cycleNumber: number) => `vehicles:service:${planId}:${cycleNumber}`;
export function parseServiceKey(dedupeKey: string | null | undefined): { planId: string; cycleNumber: number } | null {
  const match = /^vehicles:service:([^:]+):(\d+)$/.exec(dedupeKey ?? "");
  return match ? { planId: match[1] as string, cycleNumber: Number(match[2]) } : null;
}

export const planQuery = (db: TenantDb) => db.selectFrom("vehicles_service_plan").selectAll();
export type PlanRow = Awaited<ReturnType<ReturnType<typeof planQuery>["executeTakeFirstOrThrow"]>>;

/** Lo que hace falta para saber cuándo vence algo de un vehículo. */
export interface VehicleMeasure {
  points: OdometerPoint[];
  usage: UsageEstimate | null;
  due: DueContext;
}
export function measureVehicle(vehicle: Pick<VehicleRow, "tracksOdometer" | "estimatedAnnualKm">, points: OdometerPoint[], settings: VehiclesSettings, today: PlainDate): VehicleMeasure {
  // Una sección desactivada no cuenta, aunque queden lecturas de antes.
  const current = vehicle.tracksOdometer ? currentOdometer(points) : null;
  const usage = vehicle.tracksOdometer ? estimateUsage(points, today, vehicle.estimatedAnnualKm) : null;
  return {
    points,
    usage,
    due: {
      today,
      current: current === null ? null : { totalKm: odometerScale(points).toTotal(current.km, current.date), date: current.date },
      usage,
      dueSoonKm: settings.dueSoonKm,
      dueSoonDays: settings.dueSoonDays,
    },
  };
}
export function duesOfPlan(plan: PlanRow, measure: VehicleMeasure): PlanDue {
  // La última vez puede no llevar kilómetros (se registró antes de que el plan los pidiera): los de ese día.
  const lastDoneKm = plan.lastDoneOdometerKm ?? (plan.intervalKm === null ? null : assumedKm(measure.points, plan.lastDoneDate));
  const lastDoneTotalKm = lastDoneKm === null ? null : odometerScale(measure.points).toTotal(lastDoneKm, plan.lastDoneDate);
  return planDue({ intervalKm: plan.intervalKm, intervalMonths: plan.intervalMonths, lastDoneDate: plan.lastDoneDate, lastDoneTotalKm }, measure.due);
}

/** La hora a la que avisa el núcleo: lo que se declare para hoy después de ella no avisaría. */
const NOTICE_TIME = "09:00";
const nextNoticeDay = (today: PlainDate, timeZone: string, now: Date): PlainDate => (now < zonedInstant(today, NOTICE_TIME, timeZone) ? today : addToPlainDate(today, { days: 1 }));

type Declared = ReminderInput & { dedupeKey: string };
/** Pendiente que ya no hace falta: `on`, el día en que se hizo de verdad; `null`, se cancela. */
type Settled = (reminder: ReminderRecord) => PlainDate | null;

export async function refreshVehicle(source: VehiclesSource, vehicleId: string): Promise<void> {
  const { db: tx, now } = source;
  const vehicle = await tx.selectFrom("vehicles_vehicle").selectAll().where("id", "=", vehicleId).executeTakeFirstOrThrow();
  const points = await odometerPoints(tx, vehicleId);
  await storeCurrentOdometer(source, vehicle, points);

  const { timezone } = await tx.selectFrom("core_household").select("timezone").executeTakeFirstOrThrow();
  const settings = await readSettings(tx);
  const today = todayIn(timezone, now);
  const [storedPlans, inspections, policies, taxes, fines, drivers] = await Promise.all([
    planQuery(tx).where("vehicleId", "=", vehicleId).orderBy("id").execute(),
    tx.selectFrom("vehicles_inspection").select(["id", "inspectionDate", "result", "recheckByDate", "createdAt"]).where("vehicleId", "=", vehicleId).orderBy("id").execute(),
    tx
      .selectFrom("vehicles_insurance_policy")
      .leftJoin("core_contact", "core_contact.id", "vehicles_insurance_policy.insurerContactId")
      .select(["vehicles_insurance_policy.id", "vehicles_insurance_policy.startDate", "vehicles_insurance_policy.endDate", "vehicles_insurance_policy.policyholderMemberId", "vehicles_insurance_policy.createdAt", "core_contact.name as insurer"])
      .where("vehicles_insurance_policy.vehicleId", "=", vehicleId)
      .orderBy("vehicles_insurance_policy.id")
      .execute(),
    tx.selectFrom("vehicles_tax_payment").select(["id", "year", "dueDate", "paidOn"]).where("vehicleId", "=", vehicleId).orderBy("id").execute(),
    tx
      .selectFrom("vehicles_fine")
      .leftJoin("core_member", (join) => join.onRef("core_member.id", "=", "vehicles_fine.driverMemberId").on("core_member.status", "=", "ACTIVE"))
      .select(["vehicles_fine.id", "vehicles_fine.status", "vehicles_fine.reducedUntilDate", "vehicles_fine.paidOn", "core_member.id as driverId"])
      .where("vehicles_fine.vehicleId", "=", vehicleId)
      .orderBy("vehicles_fine.id")
      .execute(),
    activeDrivers(tx, vehicleId),
  ]);
  const { plans, advanced } = await storeLastDone(source, storedPlans);

  const wanted: Declared[] = [];
  const active = vehicle.archivedAt === null;
  const favorable = latestFavorable(inspections);
  const profile = countryProfile(settings.countryProfile).key;

  if (active && vehicle.hasInspection && !vehicle.isInspectionExempt) {
    if (vehicle.nextInspectionDate !== null) {
      wanted.push({
        ref: refOf("vehicle", vehicle.id),
        kind: REMINDER.itv,
        dedupeKey: itvKey(vehicle.id, vehicle.nextInspectionDate),
        titleKey: `vehicles.reminder.itv.${profile}`,
        titleParams: { vehicle: vehicle.name },
        dueDate: vehicle.nextInspectionDate,
        leadTimes: settings.leadTimes.itv,
        assigneeMemberIds: drivers,
      });
    }
    const recheck = pendingRecheck(inspections);
    if (recheck?.recheckByDate) {
      wanted.push({
        ref: refOf("inspection", recheck.id),
        kind: REMINDER.recheck,
        dedupeKey: recheckKey(recheck.id),
        titleKey: `vehicles.reminder.itvRecheck.${profile}`,
        titleParams: { vehicle: vehicle.name },
        dueDate: recheck.recheckByDate,
        leadTimes: settings.leadTimes.itv,
        assigneeMemberIds: drivers,
      });
    }
  }

  const last = lastPolicy(policies);
  if (active && vehicle.hasInsurance && last) {
    const holder = last.policyholderMemberId === null ? null : await tx.selectFrom("core_member").select("id").where("id", "=", last.policyholderMemberId).where("status", "=", "ACTIVE").executeTakeFirst();
    wanted.push({
      ref: refOf("insurancePolicy", last.id),
      kind: REMINDER.insurance,
      dedupeKey: insuranceKey(last.id),
      ...(last.insurer === null
        ? { titleKey: "vehicles.reminder.insurance", titleParams: { vehicle: vehicle.name } }
        : { titleKey: "vehicles.reminder.insuranceOf", titleParams: { vehicle: vehicle.name, insurer: last.insurer.slice(0, 120) } }),
      dueDate: last.endDate,
      leadTimes: settings.leadTimes.insurance,
      assigneeMemberIds: holder ? [holder.id] : drivers,
    });
  }

  // El impuesto y la multa son de una vez: cada uno tiene su clave y se cierra al pagarlo.
  if (active && vehicle.hasTax && !vehicle.isTaxExempt) {
    for (const tax of taxes) {
      if (tax.paidOn !== null || tax.dueDate === null) continue;
      wanted.push({
        ref: refOf("taxPayment", tax.id),
        kind: REMINDER.tax,
        dedupeKey: taxKey(tax.id),
        titleKey: `vehicles.reminder.tax.${profile}`,
        titleParams: { vehicle: vehicle.name, year: tax.year },
        dueDate: tax.dueDate,
        leadTimes: settings.leadTimes.tax,
        assigneeMemberIds: drivers,
      });
    }
  }
  for (const fine of active ? fines : []) {
    // Pasado el pronto pago ya no hay nada que recordar: lo mismo que enseña `dues.ts`.
    if (fine.status !== "PENDING" || fine.reducedUntilDate === null || fine.reducedUntilDate < today) continue;
    wanted.push({
      ref: refOf("fine", fine.id),
      kind: REMINDER.fine,
      dedupeKey: fineKey(fine.id),
      titleKey: "vehicles.reminder.fine",
      titleParams: { vehicle: vehicle.name },
      dueDate: fine.reducedUntilDate,
      leadTimes: settings.leadTimes.fine,
      assigneeMemberIds: fine.driverId === null ? drivers : [fine.driverId],
    });
  }

  const measure = measureVehicle(vehicle, points, settings, today);
  if (active && plans.length > 0) {
    // Uno ya hecho u omitido desde el núcleo no vuelve a avisar hasta el ciclo siguiente (apartado 9.2).
    const closed = new Set(
      (
        await tx
          .selectFrom("core_reminder")
          .select("dedupeKey")
          .where("dedupeKey", "in", plans.map((plan) => serviceKey(plan.id, plan.cycleNumber)))
          .where("status", "in", ["DONE", "SKIPPED"])
          .execute()
      ).map((row) => row.dedupeKey),
    );
    const noticeDay = nextNoticeDay(today, timezone, now);
    for (const plan of plans) {
      const key = serviceKey(plan.id, plan.cycleNumber);
      if (!plan.isActive || closed.has(key)) continue;
      const due = duesOfPlan(plan, measure);
      const dueDate = planReminderDate(due, plan.reminderDueDate, noticeDay);
      if (dueDate !== plan.reminderDueDate) await tx.updateTable("vehicles_service_plan").set({ reminderDueDate: dueDate }).where("id", "=", plan.id).execute();
      if (dueDate === null) continue;
      const shownKm = due.nextDueTotalKm === null ? null : odometerScale(points).toCurrentShown(due.nextDueTotalKm);
      wanted.push({
        ref: refOf("servicePlan", plan.id),
        kind: REMINDER.service,
        dedupeKey: key,
        ...(shownKm === null
          ? { titleKey: "vehicles.reminder.service", titleParams: { plan: plan.title, vehicle: vehicle.name } }
          : { titleKey: "vehicles.reminder.serviceKm", titleParams: { plan: plan.title, vehicle: vehicle.name, km: shownKm } }),
        dueDate,
        leadTimes: settings.leadTimes.service,
        assigneeMemberIds: drivers,
      });
    }
  }

  const byPlan = new Map(plans.map((plan) => [plan.id, plan]));
  const byInspection = new Map(inspections.map((inspection) => [inspection.id, inspection]));
  const byPolicy = new Map(policies.map((policy) => [policy.id, policy]));
  const paidOn = new Map([...taxes, ...fines].map((row) => [row.id, row.paidOn]));
  const isNew = (row: { createdAt: Date }) => row.createdAt.getTime() === now.getTime();
  // Lo que pedía se completa solo si lo cumple un registro de AHORA. Corregir uno que ya contaba cambia
  // la fecha pendiente, pero nadie ha hecho lo siguiente: el anterior sobra y se cancela.
  const settled: Settled = (reminder) => {
    if (!active) return null;
    const id = reminder.ref?.entityId ?? "";
    if (reminder.kind === REMINDER.service) return advanced.has(id) ? (byPlan.get(id)?.lastDoneDate ?? null) : null;
    if (reminder.kind === REMINDER.itv) return favorable && isNew(favorable) && vehicle.nextInspectionSource === "FROM_INSPECTION" && (reminder.dueDate === null || vehicle.nextInspectionDate === null || vehicle.nextInspectionDate > reminder.dueDate) ? favorable.inspectionDate : null;
    if (reminder.kind === REMINDER.recheck) return favorable && isNew(favorable) && byInspection.has(id) && favorable.inspectionDate >= (byInspection.get(id)?.inspectionDate ?? "9") ? favorable.inspectionDate : null;
    if (reminder.kind === REMINDER.insurance) return last && isNew(last) && last.id !== id && byPolicy.has(id) ? today : null;
    if (reminder.kind === REMINDER.tax || reminder.kind === REMINDER.fine) return paidOn.get(id) ?? null;
    return null;
  };
  await declare(source, { wanted, settled, today }, [
    refOf("vehicle", vehicleId),
    ...plans.map((plan) => refOf("servicePlan", plan.id)),
    ...inspections.map((inspection) => refOf("inspection", inspection.id)),
    ...policies.map((policy) => refOf("insurancePolicy", policy.id)),
    ...taxes.map((tax) => refOf("taxPayment", tax.id)),
    ...fines.map((fine) => refOf("fine", fine.id)),
  ]);
}

/** Conductores activos, el principal primero; sin ninguno, el núcleo avisa a todo el que ve el módulo. */
async function activeDrivers(tx: TenantDb, vehicleId: string): Promise<string[]> {
  const rows = await tx
    .selectFrom("vehicles_driver")
    .innerJoin("core_member", "core_member.id", "vehicles_driver.memberId")
    .select("vehicles_driver.memberId")
    .where("vehicles_driver.vehicleId", "=", vehicleId)
    .where("core_member.status", "=", "ACTIVE")
    .orderBy("vehicles_driver.isPrimary", "desc")
    .orderBy("vehicles_driver.memberId")
    .execute();
  return rows.map((row) => row.memberId);
}

/** Última vez de cada plan (RF-VEH-17 a y b). `advanced`: los que cumple una intervención de ahora. */
async function storeLastDone(source: VehiclesSource, plans: readonly PlanRow[]): Promise<{ plans: PlanRow[]; advanced: Set<string> }> {
  const { db: tx } = source;
  const advanced = new Set<string>();
  if (plans.length === 0) return { plans: [], advanced };
  const fulfilments = await tx
    .selectFrom("vehicles_service_record_plan")
    .innerJoin("vehicles_service_record", "vehicles_service_record.id", "vehicles_service_record_plan.serviceRecordId")
    .select(["vehicles_service_record_plan.servicePlanId", "vehicles_service_record.serviceDate as date", "vehicles_service_record.odometerKm", "vehicles_service_record_plan.createdAt as linkedAt"])
    .where("vehicles_service_record_plan.servicePlanId", "in", plans.map((plan) => plan.id))
    .execute();
  const result: PlanRow[] = [];
  for (const plan of plans) {
    const last = lastDoneOf({ date: plan.baselineDate, odometerKm: plan.baselineOdometerKm }, fulfilments.filter((row) => row.servicePlanId === plan.id));
    if (last.date === plan.lastDoneDate && last.odometerKm === plan.lastDoneOdometerKm) {
      result.push(plan);
      continue;
    }
    if (last.fromRecord && last.date >= plan.lastDoneDate && fulfilments.some((row) => row.servicePlanId === plan.id && row.date === last.date && row.odometerKm === last.odometerKm && row.linkedAt.getTime() === source.now.getTime())) advanced.add(plan.id);
    // Otra última vez, otro ciclo: el recordatorio anterior no se reabre y el nuevo empieza de cero.
    const next = { lastDoneDate: last.date, lastDoneOdometerKm: last.odometerKm, cycleNumber: plan.cycleNumber + 1, reminderDueDate: null };
    await tx.updateTable("vehicles_service_plan").set(next).where("id", "=", plan.id).execute();
    result.push({ ...plan, ...next });
  }
  return { plans: result, advanced };
}

/** Declara los que hacen falta y cierra los pendientes que sobran, sin tocar los demás. */
async function declare(source: VehiclesSource, { wanted, settled, today }: { wanted: readonly Declared[]; settled: Settled; today: PlainDate }, refs: readonly EntityRef[]): Promise<void> {
  const keys = new Set(wanted.map((input) => input.dedupeKey));
  const types = [...new Set(refs.map((ref) => ref.entityType))];
  for (const entityType of types) {
    const ids = refs.filter((ref) => ref.entityType === entityType).map((ref) => ref.entityId);
    for (const reminder of await pendingOfType(source.db, { moduleId: "vehicles", entityType }, ids)) {
      if (reminder.dedupeKey === null || keys.has(reminder.dedupeKey)) continue;
      const doneOn = settled(reminder);
      if (doneOn === null) await cancelByKeyFrom(source, reminder.dedupeKey);
      else await completeFrom(source, reminder.id, { completedOn: doneOn > today ? today : doneOn });
    }
  }
  for (const input of wanted) await upsertFrom(source, input);
}

/** Todos los vehículos de un hogar, cada uno en su transacción: si uno falla, los demás se repasan igual. */
export async function refreshHousehold(source: VehiclesSource): Promise<void> {
  const errors: unknown[] = [];
  const vehicles = await source.db.selectFrom("vehicles_vehicle").select("id").orderBy("id").execute();
  for (const { id } of vehicles) {
    try {
      await source.db.transaction(async (tx) => {
        if (await lockIfExists(tx, id)) await refreshVehicle({ ...source, db: tx }, id);
      });
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw errors[0];
}
