import type { EntityRef } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import type { EventHandler } from "@/core/kernel";

/** El importe ACTUAL del coste, o `null` si lo borró el propio módulo (que ya dejó su copia como debía). */
async function currentCents(tx: TenantDb, source: EntityRef): Promise<number | null> {
  const cost = await tx
    .selectFrom("core_cost")
    .select("amountCents")
    .where("sourceModule", "=", source.moduleId)
    .where("sourceType", "=", source.entityType)
    .where("sourceId", "=", source.entityId)
    .executeTakeFirst();
  return cost?.amountCents ?? null;
}

/**
 * `core.cost.updated`: la copia de trabajo del trabajo o del recibo sigue al coste (apartado 8.5,
 * RF-MAN-41 c). La entrega no tiene orden: el importe del evento puede ser viejo, así que manda el
 * coste ACTUAL, leído con la fila ya bloqueada, que es lo primero que toma quien la edita. No cambia
 * `updatedAt`: nadie la ha editado.
 */
export const onCostUpdated: EventHandler = async ({ db, payload }) => {
  const { source } = payload as { source: EntityRef };
  if (source.moduleId !== "maintenance") return;
  await db.transaction(async (tx) => {
    if (source.entityType === "intervention") {
      const row = await tx.selectFrom("maintenance_intervention").select(["id", "costCents"]).where("id", "=", source.entityId).forUpdate().executeTakeFirst();
      const cents = row ? await currentCents(tx, source) : null;
      if (row && cents !== null && cents !== row.costCents) await tx.updateTable("maintenance_intervention").set({ costCents: cents }).where("id", "=", row.id).execute();
    } else if (source.entityType === "contractBill") {
      const row = await tx.selectFrom("maintenance_contract_bill").select(["id", "amountCents"]).where("id", "=", source.entityId).forUpdate().executeTakeFirst();
      const cents = row ? await currentCents(tx, source) : null;
      if (row && cents !== null && cents !== row.amountCents) await tx.updateTable("maintenance_contract_bill").set({ amountCents: cents }).where("id", "=", row.id).execute();
    }
  });
};
