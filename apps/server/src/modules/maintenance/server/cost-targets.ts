import type { CostTargetProvider } from "@/core/kernel";
import { findAssetPage } from "./assets.repo";

/** Los elementos a los que se puede imputar un gasto (RF-NUC-174): los del inventario, sin los retirados ni los de una vivienda archivada. */
export const maintenanceCostTargets: CostTargetProvider = {
  async search(ctx, { entityType, query, limit }) {
    if (entityType !== "asset") return [];
    return (await findAssetPage(ctx.db, { q: query, limit })).slice(0, limit).map((row) => row.id);
  },
};
