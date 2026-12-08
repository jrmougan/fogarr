import type { PageQuery } from "@fogarr/core/contract";
import { cursorArgs, type TenantDb } from "@/core/db";

// Consultas Prisma del módulo. Siempre con `ctx.db` (acotado al hogar), nunca con el
// cliente sin acotar.
export function findExpenses(db: TenantDb, query: PageQuery) {
  return db.expense.findMany({
    orderBy: [{ date: "desc" }, { id: "desc" }],
    include: { splits: { orderBy: { memberId: "asc" } } },
    ...cursorArgs(query),
  });
}

export function findExpensesByIds(db: TenantDb, ids: string[]) {
  return db.expense.findMany({ where: { id: { in: ids } }, select: { id: true, description: true, date: true } });
}
