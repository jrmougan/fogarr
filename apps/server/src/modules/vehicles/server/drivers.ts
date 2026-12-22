import type { VehicleDriver } from "@fogarr/module-vehicles/domain/types";
import { createId } from "@fogarr/core/lib/ids";
import type { TenantDb } from "@/core/db";
import { invalid } from "./errors";

// Conductores habituales (RF-VEH-32). Sin ninguno, los avisos van a todo el que ve el módulo.

export type DriversInput = ReadonlyArray<{ memberId: string; isPrimary?: boolean | undefined }>;

/** De cada vehículo, el principal primero y los demás por antigüedad. En UNA consulta. */
export async function loadDrivers(db: TenantDb, vehicleIds: readonly string[]): Promise<Map<string, VehicleDriver[]>> {
  const result = new Map<string, VehicleDriver[]>(vehicleIds.map((id) => [id, []]));
  if (vehicleIds.length === 0) return result;
  const rows = await db
    .selectFrom("vehicles_driver")
    .select(["vehicleId", "memberId", "isPrimary"])
    .where("vehicleId", "in", [...vehicleIds])
    .orderBy("isPrimary", "desc")
    .orderBy("createdAt")
    .orderBy("id")
    .execute();
  for (const { vehicleId, ...driver } of rows) result.get(vehicleId)?.push(driver);
  return result;
}

/** Sin repetidos y con UN principal: el marcado o, si no hay, el primero. */
function normalized(drivers: DriversInput): VehicleDriver[] {
  if (new Set(drivers.map((driver) => driver.memberId)).size !== drivers.length) throw invalid("drivers", "Un conductor está repetido");
  const marked = drivers.filter((driver) => driver.isPrimary);
  if (marked.length > 1) throw invalid("drivers", "Solo puede haber un conductor principal");
  const primary = (marked[0] ?? drivers[0])?.memberId;
  return drivers.map(({ memberId }) => ({ memberId, isPrimary: memberId === primary }));
}

/** Deja la lista como se pide, con el vehículo bloqueado; quien ya estaba conserva su antigüedad. Devuelve si cambió algo. */
export async function setDrivers(tx: TenantDb, vehicleId: string, input: DriversInput, now: Date): Promise<boolean> {
  const wanted = normalized(input);
  const ids = wanted.map((driver) => driver.memberId);
  if (ids.length > 0) {
    // Congela la pertenencia hasta el final: una baja simultánea espera.
    await tx.selectFrom("core_household").select("id").forKeyShare().execute();
    const active = await tx.selectFrom("core_member").select("id").where("id", "in", ids).where("status", "=", "ACTIVE").execute();
    if (active.length !== ids.length) throw invalid("drivers", "Un conductor no es un miembro activo del hogar");
  }
  const current = new Map((await tx.selectFrom("vehicles_driver").select(["id", "memberId", "isPrimary"]).where("vehicleId", "=", vehicleId).execute()).map((row) => [row.memberId, row]));
  const removed = [...current.values()].filter((row) => !ids.includes(row.memberId)).map((row) => row.id);
  const demoted = [...current.values()].filter((row) => row.isPrimary && !removed.includes(row.id) && !wanted.some((driver) => driver.isPrimary && driver.memberId === row.memberId)).map((row) => row.id);
  // El principal anterior deja de serlo antes: el índice único solo admite uno.
  if (removed.length > 0) await tx.deleteFrom("vehicles_driver").where("id", "in", removed).execute();
  if (demoted.length > 0) await tx.updateTable("vehicles_driver").set({ isPrimary: false, updatedAt: now }).where("id", "in", demoted).execute();
  let changed = removed.length > 0 || demoted.length > 0;
  for (const [index, { memberId, isPrimary }] of wanted.entries()) {
    const row = current.get(memberId);
    if (!row) {
      // Un milisegundo entre uno y otro: la antigüedad de los que entran a la vez es el orden enviado.
      const createdAt = new Date(now.getTime() + index);
      await tx.insertInto("vehicles_driver").values({ id: createId(), vehicleId, memberId, isPrimary, createdAt, updatedAt: createdAt }).execute();
    } else if (isPrimary && !row.isPrimary) {
      await tx.updateTable("vehicles_driver").set({ isPrimary, updatedAt: now }).where("id", "=", row.id).execute();
    } else continue;
    changed = true;
  }
  return changed;
}
