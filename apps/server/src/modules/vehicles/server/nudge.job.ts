import { daysBetween } from "@fogarr/module-vehicles/domain/odometer-rules";
import { todayIn } from "@fogarr/core/lib/dates";
import { forEachHousehold, type HouseholdJobScope } from "@/core/jobs";
import type { JobHandler } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { refOf } from "./common";
import { readSettings } from "./read-settings";

const TYPE = "vehicles.odometer.stale";
/**
 * Días dentro de cada periodo en los que aún se avisa. La bandeja borra los avisos a los 90: pasados
 * estos no quedaría constancia del ya enviado y, con un periodo más largo, se repetiría.
 */
const NOTICE_WINDOW_DAYS = 80;

/**
 * Pide una lectura al conductor principal (RF-VEH-07c) si el vehículo tiene planes por kilómetros y
 * lleva más de N días sin ninguna. Como mucho una vez cada N días por vehículo, se ejecute lo que se
 * ejecute. Sin conductores, a todo el que ve el módulo, como los recordatorios (RF-VEH-32 b).
 */
export async function nudgeHousehold({ householdId, household, db, now }: Pick<HouseholdJobScope, "householdId" | "db" | "now"> & { household: { timezone: string } }): Promise<void> {
  const { odometerNudgeDays: days } = await readSettings(db);
  if (days === 0) return;
  const vehicles = await db
    .selectFrom("vehicles_vehicle")
    .select(["id", "name", "createdAt", "currentOdometerDate"])
    .where("archivedAt", "is", null)
    .where("tracksOdometer", "=", true)
    .where("id", "in", (eb) => eb.selectFrom("vehicles_service_plan").select("vehicleId").where("isActive", "=", true).where("intervalKm", "is not", null))
    .orderBy("id")
    .execute();
  if (vehicles.length === 0) return;
  const ids = vehicles.map((vehicle) => vehicle.id);
  const [drivers, sent] = await Promise.all([
    db
      .selectFrom("vehicles_driver")
      .innerJoin("core_member", "core_member.id", "vehicles_driver.memberId")
      .select(["vehicles_driver.vehicleId", "vehicles_driver.memberId"])
      .where("vehicles_driver.vehicleId", "in", ids)
      .where("core_member.status", "=", "ACTIVE")
      .orderBy("vehicles_driver.isPrimary", "desc")
      .orderBy("vehicles_driver.createdAt")
      .orderBy("vehicles_driver.id")
      .execute(),
    db.selectFrom("core_notification").select(["refId", "createdAt"]).where("type", "=", TYPE).where("refId", "in", ids).execute(),
  ]);
  const today = todayIn(household.timezone, now);
  for (const vehicle of vehicles) {
    const since = vehicle.currentOdometerDate ?? todayIn(household.timezone, vehicle.createdAt);
    const elapsed = daysBetween(since, today);
    if (elapsed <= days) continue;
    const period = Math.floor((elapsed - 1) / days);
    if (elapsed - period * days > NOTICE_WINDOW_DAYS) continue;
    if (sent.some((notice) => notice.refId === vehicle.id && daysBetween(todayIn(household.timezone, notice.createdAt), today) < days)) continue;
    const driver = drivers.find((row) => row.vehicleId === vehicle.id);
    await db.transaction((tx) =>
      notifyFrom(
        { householdId, db: tx, actorMemberId: null, now },
        {
          type: TYPE,
          recipients: driver ? [driver.memberId] : "all",
          titleKey: "vehicles.notification.odometerStale.title",
          bodyKey: "vehicles.notification.odometerStale.body",
          params: { vehicle: vehicle.name, days: period * days },
          ref: refOf("odometer", vehicle.id),
          dedupeKey: `vehicles:odometerStale:${vehicle.id}:${since}:${period}`,
        },
      ),
    );
  }
}

/** Trabajo semanal `vehicles.odometer.nudge` (apartado 9.3). */
export const nudgeOdometer: JobHandler = async (_payload, run) => {
  await forEachHousehold("vehicles", { now: run.now, ...(run.signal ? { signal: run.signal } : {}) }, nudgeHousehold);
};
