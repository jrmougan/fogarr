import type { PageQuery } from "@fogarr/core/contract";
import { cursorArgs, type TenantDb } from "@/core/db";

// Consultas Prisma del módulo. Siempre con `ctx.db` (acotado al hogar), nunca con el
// cliente sin acotar.
export function findLists(db: TenantDb, query: PageQuery) {
  return db.list.findMany({
    where: { archivedAt: null },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    include: { items: { select: { isChecked: true } } },
    ...cursorArgs(query),
  });
}

export function findListsByIds(db: TenantDb, ids: string[]) {
  return db.list.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
}
