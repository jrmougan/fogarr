import { findOdometerConflict, isOdometerJump, currentOdometer, type OdometerPoint } from "@fogarr/module-vehicles/domain/odometer-rules";
import type { VehicleOdometerSource, VehicleWarning } from "@fogarr/module-vehicles/domain/types";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { TenantDb } from "@/core/db";
import { emitFrom } from "@/core/events";
import type { VehiclesSource } from "./common";
import { odometerInconsistent } from "./errors";

// Lecturas del cuentakilómetros (RF-VEH-07): la comprobación y las que salen de otro registro. Con el
// vehículo ya bloqueado (`lockVehicle`).

export const readingQuery = (db: TenantDb) => db.selectFrom("vehicles_odometer_reading").selectAll();
export type ReadingRow = Awaited<ReturnType<ReturnType<typeof readingQuery>["executeTakeFirstOrThrow"]>>;

export const toPoint = (row: Pick<ReadingRow, "id" | "readingDate" | "odometerKm" | "previousFinalKm">): OdometerPoint => ({
  id: row.id,
  date: row.readingDate,
  km: row.odometerKm,
  previousFinalKm: row.previousFinalKm,
});

export async function odometerPoints(db: TenantDb, vehicleId: string): Promise<OdometerPoint[]> {
  const rows = await db.selectFrom("vehicles_odometer_reading").select(["id", "readingDate", "odometerKm", "previousFinalKm"]).where("vehicleId", "=", vehicleId).orderBy("readingDate").orderBy("id").execute();
  return rows.map(toPoint);
}

/**
 * Comprueba la lectura recién escrita contra las demás: si no encaja, 422 con la que choca; si salta
 * demasiado, el aviso. `all`: todas contra todas (un cambio de cuentakilómetros mueve a las siguientes).
 */
export async function checkReading(tx: TenantDb, vehicleId: string, readingId: string, options: { all?: boolean } = {}): Promise<VehicleWarning[]> {
  const points = await odometerPoints(tx, vehicleId);
  const conflict = findOdometerConflict(points, options.all ? undefined : readingId);
  if (conflict) {
    const other = conflict.earlier.id === readingId ? conflict.later : conflict.earlier;
    throw odometerInconsistent({ readingDate: other.date, odometerKm: other.km, relation: other === conflict.earlier ? "EARLIER" : "LATER" });
  }
  return isOdometerJump(points, readingId) ? ["ODOMETER_JUMP"] : [];
}

export interface DerivedReading {
  /** El registro del que sale. Las de la ficha usan `purchase` y `sale` con el id del vehículo. */
  sourceType: "refuel" | "serviceRecord" | "inspection" | "issue" | "purchase" | "sale";
  sourceId: string;
  source: VehicleOdometerSource;
  date: PlainDate;
  /** `null`: el registro no lleva kilómetros; si tenía lectura, se borra. */
  km: number | null;
}

/** Deja la lectura de un registro como el registro (RF-VEH-07 b). Sin cambios no escribe nada. */
export async function setDerivedReading(source: VehiclesSource, vehicleId: string, reading: DerivedReading): Promise<VehicleWarning[]> {
  const { db: tx, now } = source;
  const { sourceType, sourceId, date, km } = reading;
  const current = await readingQuery(tx).where("sourceType", "=", sourceType).where("sourceId", "=", sourceId).executeTakeFirst();
  if (km === null) {
    if (current) await tx.deleteFrom("vehicles_odometer_reading").where("id", "=", current.id).execute();
    return [];
  }
  if (current && current.readingDate === date && current.odometerKm === km) return [];
  const id = current?.id ?? createId();
  if (current) {
    await tx.updateTable("vehicles_odometer_reading").set({ readingDate: date, odometerKm: km, updatedAt: now }).where("id", "=", id).execute();
  } else {
    await tx
      .insertInto("vehicles_odometer_reading")
      .values({ id, vehicleId, readingDate: date, odometerKm: km, source: reading.source, sourceType, sourceId, createdByMemberId: source.actor.memberId, createdAt: now, updatedAt: now })
      .execute();
  }
  const warnings = await checkReading(tx, vehicleId, id);
  await emitReading(source, { id, vehicleId, readingDate: date, odometerKm: km, source: reading.source });
  return warnings;
}

export async function emitReading(source: VehiclesSource, row: Pick<ReadingRow, "id" | "vehicleId" | "readingDate" | "odometerKm" | "source">): Promise<void> {
  await emitFrom(
    source,
    "vehicles.odometerReading.recorded",
    { vehicleId: row.vehicleId, readingId: row.id, readingDate: row.readingDate, odometerKm: row.odometerKm, source: row.source },
    { ref: { moduleId: "vehicles", entityType: "vehicle", entityId: row.vehicleId } },
  );
}

/** Lo que marca hoy el vehículo, copiado en su ficha (RF-VEH-07 d). */
export async function storeCurrentOdometer(source: VehiclesSource, vehicle: { id: string; currentOdometerKm: number | null; currentOdometerDate: PlainDate | null }, points: readonly OdometerPoint[]): Promise<void> {
  const current = currentOdometer(points);
  const wanted = { currentOdometerKm: current?.km ?? null, currentOdometerDate: current?.date ?? null };
  if (wanted.currentOdometerKm === vehicle.currentOdometerKm && wanted.currentOdometerDate === vehicle.currentOdometerDate) return;
  await source.db.updateTable("vehicles_vehicle").set(wanted).where("id", "=", vehicle.id).execute();
}
