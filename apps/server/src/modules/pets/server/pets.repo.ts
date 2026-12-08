import type { PageQuery } from "@fogarr/core/contract";
import { keysetPage, type TenantDb } from "@/core/db";

// Consultas del módulo (Kysely). Siempre con `ctx.db` (acotado al hogar), nunca con el
// cliente sin acotar.
export function findPets(db: TenantDb, query: PageQuery) {
  return keysetPage(
    db
      .selectFrom("pets_pet")
      .select(["id", "name", "speciesKey", "breed", "sex", "status", "birthDate", "isBirthDateApproximate"])
      .where("status", "=", "ACTIVE"),
    {
      table: "pets_pet",
      orderBy: [
        { column: "name", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
      query,
    },
  ).execute();
}

export async function findPetsByIds(db: TenantDb, ids: string[]) {
  if (ids.length === 0) return [];
  return db.selectFrom("pets_pet").select(["id", "name", "breed"]).where("id", "in", ids).execute();
}
