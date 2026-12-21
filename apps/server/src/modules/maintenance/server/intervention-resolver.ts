import type { EntityResolver } from "@/core/kernel";

/** Trabajos hechos: su título y, de subtítulo, el elemento o la vivienda. Sin permiso, ninguno. */
export const resolveInterventions: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("maintenance.intervention.read")) return [];
  const rows = await ctx.db
    .selectFrom("maintenance_intervention")
    .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_intervention.propertyId")
    .leftJoin("maintenance_asset", "maintenance_asset.id", "maintenance_intervention.assetId")
    .select(["maintenance_intervention.id", "maintenance_intervention.title", "maintenance_property.name as propertyName", "maintenance_asset.name as assetName"])
    .where("maintenance_intervention.id", "in", ids)
    .execute();
  return rows.map((row) => ({ id: row.id, title: row.title, subtitle: row.assetName ?? row.propertyName }));
};
