import { todayIn } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { cancelForFrom, upsertFrom } from "@/core/reminders";
import { todayOf, type MaintenanceSource } from "./common";
import { readSettings } from "./settings.service";

// Aviso de fin de garantía (RF-MAN-15; apartado 8.3): un recordatorio por garantía vigente, sin
// asignados. Al pasar la fecha, el trabajo de reconciliación lo retira.

export const warrantyRef = (warrantyId: string) => ({ moduleId: "maintenance", entityType: "warranty", entityId: warrantyId }) as const;

const joined = (db: TenantDb) =>
  db
    .selectFrom("maintenance_warranty")
    .innerJoin("maintenance_asset", "maintenance_asset.id", "maintenance_warranty.assetId")
    .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_asset.propertyId");

/** Deja los recordatorios de garantía de esos elementos (o de todos) como deben estar. Idempotente. */
export async function syncWarrantyReminders(source: MaintenanceSource, assetIds: readonly string[] | "all"): Promise<void> {
  if (assetIds !== "all" && assetIds.length === 0) return;
  await source.db.transaction(async (tx) => {
    let query = joined(tx).select([
      "maintenance_warranty.id",
      "maintenance_warranty.endDate",
      "maintenance_asset.name as assetName",
      "maintenance_asset.status",
      "maintenance_property.archivedAt",
    ]);
    if (assetIds !== "all") query = query.where("maintenance_warranty.assetId", "in", assetIds);
    const warranties = await query.orderBy("maintenance_warranty.id").execute();
    if (warranties.length === 0) return;
    const { timezone } = await tx.selectFrom("core_household").select("timezone").executeTakeFirstOrThrow();
    const today = todayIn(timezone, source.now);
    const { warrantyLeadTimes } = await readSettings({ db: tx });
    const inside = { ...source, db: tx };
    for (const warranty of warranties) {
      const ref = warrantyRef(warranty.id);
      if (warranty.endDate < today || warranty.status === "RETIRED" || warranty.archivedAt !== null) {
        await cancelForFrom(inside, ref);
        continue;
      }
      await upsertFrom(inside, {
        ref,
        kind: "maintenance.warranty",
        dedupeKey: `maintenance:warranty:${warranty.id}`,
        titleKey: "maintenance.reminder.warranty",
        titleParams: { asset: warranty.assetName },
        dueDate: warranty.endDate,
        leadTimes: warrantyLeadTimes,
      });
    }
  });
}

/** Garantías que terminan entre hoy y `until`, de elementos sin retirar en viviendas sin archivar, por fecha. */
export async function expiringWarranties(
  ctx: HouseholdContext,
  filter: { propertyId?: string; until: string; limit: number },
): Promise<{ items: Array<{ id: string; assetId: string; assetName: string; endDate: string }>; total: number }> {
  let query = joined(ctx.db)
    .where("maintenance_warranty.endDate", ">=", todayOf(ctx))
    .where("maintenance_warranty.endDate", "<=", filter.until)
    .where("maintenance_asset.status", "<>", "RETIRED")
    .where("maintenance_property.archivedAt", "is", null);
  if (filter.propertyId !== undefined) query = query.where("maintenance_asset.propertyId", "=", filter.propertyId);
  const [items, { total }] = await Promise.all([
    query
      .select(["maintenance_warranty.id", "maintenance_warranty.assetId", "maintenance_asset.name as assetName", "maintenance_warranty.endDate"])
      .orderBy("maintenance_warranty.endDate")
      .orderBy("maintenance_warranty.id")
      .limit(filter.limit)
      .execute(),
    query.select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("total")).executeTakeFirstOrThrow(),
  ]);
  return { items, total };
}
