import { normalizePlate } from "@fogarr/module-vehicles/domain/plate";
import { normalizeText } from "@fogarr/core/lib/text";
import type { CostTargetProvider } from "@/core/kernel";

/**
 * A qué se puede imputar un gasto (RF-NUC-174): los vehículos del garaje, por nombre, matrícula, marca
 * o modelo; los vendidos y los archivados, no. Sus registros tampoco: cada uno tiene ya su gasto.
 */
export const vehiclesCostTargets: CostTargetProvider = {
  async search(ctx, { entityType, query, limit }) {
    if (entityType !== "vehicle") return [];
    // Un hogar tiene pocos vehículos: se filtran aquí, sin una columna de búsqueda.
    const rows = await ctx.db.selectFrom("vehicles_vehicle").select(["id", "name", "plate", "make", "model"]).where("archivedAt", "is", null).orderBy("name").orderBy("id").execute();
    const text = normalizeText(query);
    const plate = normalizePlate(query);
    return rows
      .filter((row) => normalizeText([row.name, row.make, row.model].filter(Boolean).join(" ")).includes(text) || (plate !== null && row.plate !== null && row.plate.includes(plate)))
      .slice(0, limit)
      .map((row) => row.id);
  },
};
