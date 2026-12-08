import type { PageQuery } from "@fogarr/core/contract";
import { keysetPage, type TenantDb } from "@/core/db";

// Consultas del módulo (Kysely). Siempre con `ctx.db` (acotado al hogar), nunca con el
// cliente sin acotar.
export function findVehicles(db: TenantDb, query: PageQuery) {
  return keysetPage(
    db
      .selectFrom("vehicles_vehicle")
      .select(["id", "type", "name", "make", "model", "plate", "fuelType", "currentOdometerKm", "nextInspectionDate", "archivedAt"])
      .where("archivedAt", "is", null),
    {
      table: "vehicles_vehicle",
      orderBy: [
        { column: "name", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
      query,
    },
  ).execute();
}

export async function findVehiclesByIds(db: TenantDb, ids: string[]) {
  if (ids.length === 0) return [];
  return db.selectFrom("vehicles_vehicle").select(["id", "name", "plate"]).where("id", "in", ids).execute();
}
