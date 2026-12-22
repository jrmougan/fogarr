import { unitPriceFor } from "@fogarr/module-vehicles/domain/energy";
import { MAX_UNIT_PRICE_MILLIS } from "@fogarr/module-vehicles/domain/types";
import type { EntityRef } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import type { EventHandler } from "@/core/kernel";

const TABLES = { refuel: "vehicles_refuel", serviceRecord: "vehicles_service_record", inspection: "vehicles_inspection", insurancePolicy: "vehicles_insurance_policy", taxPayment: "vehicles_tax_payment", fine: "vehicles_fine", otherCost: "vehicles_other_cost" } as const;
type Costable = keyof typeof TABLES;
const isCostable = (type: string): type is Costable => type in TABLES;

/** El importe ACTUAL del coste, o `null` si lo borró el propio módulo. */
async function currentCents(tx: TenantDb, source: EntityRef): Promise<number | null> {
  const cost = await tx.selectFrom("core_cost").select("amountCents").where("sourceModule", "=", source.moduleId).where("sourceType", "=", source.entityType).where("sourceId", "=", source.entityId).executeTakeFirst();
  return cost?.amountCents ?? null;
}

/**
 * `core.cost.updated`: el importe se editó en Gastos y la copia del registro lo sigue; su fecha, no
 * (apartado 8.1). La entrega no tiene orden: manda el coste ACTUAL, leído con el registro ya bloqueado.
 * No cambia `updatedAt`: nadie ha editado el registro. En un repostaje, el precio por unidad deja de
 * cuadrar y se rehace con el importe nuevo.
 */
export const onCostUpdated: EventHandler = async ({ db, payload }) => {
  const { source } = payload as { source: EntityRef };
  const { entityType, entityId } = source;
  if (source.moduleId !== "vehicles" || !isCostable(entityType)) return;
  await db.transaction(async (tx) => {
    if (entityType === "refuel") {
      const row = await tx.selectFrom("vehicles_refuel").select(["amountCents", "quantityMilli"]).where("id", "=", entityId).forUpdate().executeTakeFirst();
      const cents = row ? await currentCents(tx, source) : null;
      if (!row || cents === null || cents === row.amountCents) return;
      const price = unitPriceFor(row.quantityMilli, cents);
      await tx.updateTable("vehicles_refuel").set({ amountCents: cents, unitPriceMillis: price > MAX_UNIT_PRICE_MILLIS ? null : price }).where("id", "=", entityId).execute();
      return;
    }
    const table = TABLES[entityType];
    const row = await tx.selectFrom(table).select("amountCents").where("id", "=", entityId).forUpdate().executeTakeFirst();
    const cents = row ? await currentCents(tx, source) : null;
    if (row && cents !== null && cents !== row.amountCents) await tx.updateTable(table).set({ amountCents: cents }).where("id", "=", entityId).execute();
  });
};
