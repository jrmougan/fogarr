import type { PageQuery } from "@fogarr/core/contract";
import { cursorArgs, type TenantDb } from "@/core/db";

// Consultas Prisma del módulo. Siempre con `ctx.db` (acotado al hogar), nunca con el
// cliente sin acotar.
export function findProperties(db: TenantDb, query: PageQuery) {
  return db.maintenanceProperty.findMany({
    where: { archivedAt: null },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    ...cursorArgs(query),
  });
}

export function findPropertiesByIds(db: TenantDb, ids: string[]) {
  return db.maintenanceProperty.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, city: true } });
}
