import type { PageQuery } from "@fogarr/core/contract";
import { cursorArgs, type TenantDb } from "@/core/db";

// Consultas Prisma del módulo. Siempre con `ctx.db` (acotado al hogar), nunca con el
// cliente sin acotar.
export function findPets(db: TenantDb, query: PageQuery) {
  return db.pet.findMany({
    where: { status: "ACTIVE" },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    ...cursorArgs(query),
  });
}

export function findPetsByIds(db: TenantDb, ids: string[]) {
  return db.pet.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, breed: true } });
}
