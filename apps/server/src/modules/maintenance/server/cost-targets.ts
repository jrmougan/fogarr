import { normalizeText } from "@fogarr/core/lib/text";
import type { CostTargetProvider } from "@/core/kernel";
import { findAssetPage } from "./assets.repo";
import { selectProperties } from "./properties.repo";

/**
 * A qué se puede imputar un gasto (RF-NUC-174): las viviendas sin archivar y los elementos del
 * inventario, sin los retirados ni los de una vivienda archivada. Un contrato, no: tiene sus recibos.
 */
export const maintenanceCostTargets: CostTargetProvider = {
  async search(ctx, { entityType, query, limit }) {
    if (entityType === "asset") return (await findAssetPage(ctx.db, { q: query, limit })).slice(0, limit).map((row) => row.id);
    if (entityType !== "property") return [];
    // Un hogar tiene pocas viviendas: se filtran aquí, sin una columna de búsqueda.
    const text = normalizeText(query);
    const rows = await selectProperties(ctx.db).where("archivedAt", "is", null).orderBy("sortOrder").orderBy("id").execute();
    return rows.filter((row) => normalizeText([row.name, row.city].filter(Boolean).join(" ")).includes(text)).slice(0, limit).map((row) => row.id);
  },
};
