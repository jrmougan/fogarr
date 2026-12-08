import type { PageQuery } from "@fogarr/core/contract";
import { cursorArgs, type TenantDb } from "@/core/db";

// Consultas Prisma del módulo. Siempre con `ctx.db` (acotado al hogar), nunca con el
// cliente sin acotar.
export function findVehicles(db: TenantDb, query: PageQuery) {
  return db.vehicle.findMany({
    where: { archivedAt: null },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    ...cursorArgs(query),
  });
}

export function findVehiclesByIds(db: TenantDb, ids: string[]) {
  return db.vehicle.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, plate: true } });
}
