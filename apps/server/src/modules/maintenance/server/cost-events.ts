import type { EntityRef } from "@fogarr/core/kernel";
import type { EventHandler } from "@/core/kernel";

/**
 * `core.cost.updated`: la copia de trabajo de la intervención sigue al coste (apartado 8.5, RF-MAN-41 c).
 * La entrega no tiene orden: el importe del evento puede ser viejo, así que manda el coste ACTUAL,
 * leído con la fila de la intervención ya bloqueada, que es lo primero que toma quien la edita.
 * No cambia `updatedAt`: nadie ha editado el trabajo.
 */
export const onCostUpdated: EventHandler = async ({ db, payload }) => {
  const { source } = payload as { source: EntityRef };
  if (source.moduleId !== "maintenance" || source.entityType !== "intervention") return;
  await db.transaction(async (tx) => {
    const row = await tx.selectFrom("maintenance_intervention").select(["id", "costCents"]).where("id", "=", source.entityId).forUpdate().executeTakeFirst();
    if (!row) return;
    const cost = await tx
      .selectFrom("core_cost")
      .select("amountCents")
      .where("sourceModule", "=", source.moduleId)
      .where("sourceType", "=", source.entityType)
      .where("sourceId", "=", source.entityId)
      .executeTakeFirst();
    // Sin coste, lo borró el propio módulo, que ya vació la copia.
    if (!cost || cost.amountCents === row.costCents) return;
    await tx.updateTable("maintenance_intervention").set({ costCents: cost.amountCents }).where("id", "=", row.id).execute();
  });
};
