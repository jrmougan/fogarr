import type { EntityResolver } from "@/core/kernel";

/** Tareas para pintar una `EntityRef` (apartado 8.1): su título y, debajo, el elemento o la vivienda. */
export const resolveTasks: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("maintenance.task.read")) return [];
  const rows = await ctx.db
    .selectFrom("maintenance_task")
    .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_task.propertyId")
    .leftJoin("maintenance_asset", "maintenance_asset.id", "maintenance_task.assetId")
    .select(["maintenance_task.id", "maintenance_task.title", "maintenance_property.name as propertyName", "maintenance_asset.name as assetName"])
    .where("maintenance_task.id", "in", ids)
    .execute();
  return rows.map((row) => ({ id: row.id, title: row.title, subtitle: row.assetName ?? row.propertyName }));
};
