import type { EntityResolver } from "@/core/kernel";

// Resolutores de vivienda, elemento y garantía (apartado 8.1): título y subtítulo para pintar una
// `EntityRef`. El enlace sale del descriptor, salvo el de la garantía, que es el de su elemento.

export const resolveProperties: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("maintenance.property.read")) return [];
  const rows = await ctx.db.selectFrom("maintenance_property").select(["id", "name", "city"]).where("id", "in", ids).execute();
  return rows.map((row) => ({ id: row.id, title: row.name, ...(row.city ? { subtitle: row.city } : {}) }));
};

export const resolveAssets: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("maintenance.asset.read")) return [];
  const rows = await ctx.db.selectFrom("maintenance_asset").select(["id", "name", "brand", "model"]).where("id", "in", ids).execute();
  return rows.map((row) => {
    const subtitle = [row.brand, row.model].filter(Boolean).join(" ");
    return { id: row.id, title: row.name, ...(subtitle ? { subtitle } : {}) };
  });
};

export const resolveWarranties: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("maintenance.asset.read")) return [];
  const rows = await ctx.db
    .selectFrom("maintenance_warranty")
    .innerJoin("maintenance_asset", "maintenance_asset.id", "maintenance_warranty.assetId")
    .select(["maintenance_warranty.id", "maintenance_warranty.assetId", "maintenance_warranty.reference", "maintenance_asset.name"])
    .where("maintenance_warranty.id", "in", ids)
    .execute();
  return rows.map((row) => ({ id: row.id, title: row.name, ...(row.reference ? { subtitle: row.reference } : {}), href: `/maintenance/assets/${row.assetId}` }));
};
