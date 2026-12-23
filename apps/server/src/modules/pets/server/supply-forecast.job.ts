import { todayIn } from "@fogarr/core/lib/dates";
import { forEachHousehold } from "@/core/jobs";
import { logger, type JobHandler } from "@/core/kernel";
import type { PetsSource } from "./common";
import { declareRestock, lockSupply, proposeOnce, recalculate, restockOnOf } from "./supply-reminders";

// El repaso diario de los suministros (apartado 9.3), también los de todas las mascotas: recalcula cuándo se
// acaban, repone sus avisos y, llegado su día, propone la compra (RF-MAS-93 a). Es idempotente. Cada uno va en
// su transacción y falla por separado.

export const forecastSupplies: JobHandler = async (_payload, run) => {
  await forEachHousehold("pets", { now: run.now, signal: run.signal }, async ({ householdId, db, actor, now, household }) => {
    const today = todayIn(household.timezone, now);
    const supplies = await db.selectFrom("pets_supply").select("id").where("isActive", "=", true).orderBy("id").execute();
    let failures = 0;
    for (const { id } of supplies) {
      if (run.signal.aborted) break;
      try {
        await db.transaction((tx) => reviewSupply({ householdId, db: tx, actor, now }, id, today));
      } catch (error) {
        failures += 1;
        logger.error({ job: "pets.supply.forecast", householdId, supplyId: id, err: error instanceof Error ? error.message : String(error) }, "repaso de un suministro fallido");
      }
    }
    if (failures > 0) throw new Error(`${failures} repasos de suministros fallidos`);
  });
};

async function reviewSupply(source: PetsSource, supplyId: string, today: string): Promise<void> {
  const locked = await lockSupply(source.db, supplyId);
  if (!locked?.supply.isActive) return;
  const supply = await recalculate(source, locked.supply);
  const restockOn = restockOnOf(supply);
  if (restockOn !== null && restockOn <= today) await proposeOnce(source, supply);
  await declareRestock(source, supply, supply.petId === null ? null : (locked.pets.get(supply.petId) ?? null));
}
