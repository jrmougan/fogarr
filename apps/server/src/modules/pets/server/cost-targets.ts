import { normalizeText } from "@fogarr/core/lib/text";
import type { CostTargetProvider } from "@/core/kernel";

/**
 * A qué se puede imputar un gasto (RF-MAS-116, RF-NUC-174): las mascotas de casa, por nombre. Sus visitas
 * no: cada una tiene ya su gasto.
 */
export const petsCostTargets: CostTargetProvider = {
  async search(ctx, { entityType, query, limit }) {
    if (entityType !== "pet") return [];
    // Son pocas: se filtran aquí, sin una columna de búsqueda.
    const rows = await ctx.db.selectFrom("pets_pet").select(["id", "name"]).where("status", "in", ["ACTIVE", "LOST"]).orderBy("name").orderBy("id").execute();
    const text = normalizeText(query);
    return rows
      .filter((row) => normalizeText(row.name).includes(text))
      .slice(0, limit)
      .map((row) => row.id);
  },
};
