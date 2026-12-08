import type { PageQuery } from "@fogarr/core/contract";
import { keysetPage, type TenantDb } from "@/core/db";

// Consultas del módulo (Kysely). Siempre con `ctx.db` (acotado al hogar), nunca con el
// cliente sin acotar.
export function findProperties(db: TenantDb, query: PageQuery) {
  return keysetPage(
    db
      .selectFrom("maintenance_property")
      .select(["id", "name", "kind", "tenure", "isDefault", "city", "sortOrder", "archivedAt"])
      .where("archivedAt", "is", null),
    {
      table: "maintenance_property",
      orderBy: [
        { column: "sortOrder", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
      query,
    },
  ).execute();
}

export async function findPropertiesByIds(db: TenantDb, ids: string[]) {
  if (ids.length === 0) return [];
  return db.selectFrom("maintenance_property").select(["id", "name", "city"]).where("id", "in", ids).execute();
}
