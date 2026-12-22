import type { EventHandler } from "@/core/kernel";
import { lockIfExists, type VehiclesSource } from "./common";
import { refreshVehicle } from "./refresh";

/**
 * Quita a un miembro de los vehículos que conduce (RF-VEH-32 c). Si era el principal, pasa a serlo el
 * siguiente por antigüedad en el vehículo. Sus recordatorios se reasignan al ponerlos al día.
 */
async function releaseDriver(source: VehiclesSource, memberId: string): Promise<void> {
  const driven = await source.db.selectFrom("vehicles_driver").select("vehicleId").where("memberId", "=", memberId).orderBy("vehicleId").execute();
  for (const { vehicleId } of driven) {
    await source.db.transaction(async (tx) => {
      if (!(await lockIfExists(tx, vehicleId))) return;
      const removed = await tx.deleteFrom("vehicles_driver").where("vehicleId", "=", vehicleId).where("memberId", "=", memberId).returning("isPrimary").executeTakeFirst();
      if (!removed) return;
      if (removed.isPrimary) {
        const next = await tx.selectFrom("vehicles_driver").select("id").where("vehicleId", "=", vehicleId).orderBy("createdAt").orderBy("id").executeTakeFirst();
        if (next) await tx.updateTable("vehicles_driver").set({ isPrimary: true, updatedAt: source.now }).where("id", "=", next.id).execute();
      }
      await refreshVehicle({ ...source, db: tx }, vehicleId);
    });
  }
}

const SYSTEM = { kind: "system", memberId: null } as const;

/** `core.member.left`. Repetir la entrega no encuentra nada que quitar. */
export const onMemberLeft: EventHandler = async ({ payload, householdId, db, now }) => {
  const { memberId } = payload as { memberId: string };
  // Quien ha vuelto antes de que se procesara su baja sigue conduciendo lo suyo (RF-NUC-40).
  const back = await db.selectFrom("core_member").select("id").where("id", "=", memberId).where("status", "=", "ACTIVE").executeTakeFirst();
  if (!back) await releaseDriver({ householdId, db, actor: SYSTEM, now }, memberId);
};

/** Lo mismo para quien salió con el módulo desactivado, que el bus no entrega. Lo llama el trabajo diario. */
export async function releaseDeparted(source: VehiclesSource): Promise<void> {
  const departed = await source.db
    .selectFrom("core_member")
    .select("id")
    .where("status", "<>", "ACTIVE")
    .where("id", "in", (eb) => eb.selectFrom("vehicles_driver").select("memberId"))
    .orderBy("id")
    .execute();
  for (const { id } of departed) await releaseDriver(source, id);
}
