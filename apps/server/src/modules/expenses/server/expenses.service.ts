import type { Page, PageQuery } from "@fogarr/core/contract";
import type { Expense } from "@fogarr/module-expenses/domain/types";
import { instantFromDb, plainDateFromDb, toPage } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { findExpenses } from "./expenses.repo";

// Servicios del módulo: funciones públicas `(ctx, input) → resultado` que devuelven los
// tipos de salida del contrato (`domain/types.ts`), nunca filas de Prisma. No conocen
// `Request`, cookies ni cabeceras. Toda escritura empieza por `requirePermission(ctx, …)`.
//
// TODO(expenses): resto de servicios de docs/spec/02-gastos.md.

function toExpense(row: Awaited<ReturnType<typeof findExpenses>>[number]): Expense {
  return {
    id: row.id,
    description: row.description,
    amountCents: row.amountCents,
    currency: row.currency,
    date: plainDateFromDb(row.date),
    categoryId: row.categoryId,
    paidByMemberId: row.paidByMemberId,
    splitStrategy: row.splitStrategy,
    splits: row.splits.map((split) => ({ memberId: split.memberId, amountCents: split.amountCents })),
    createdAt: instantFromDb(row.createdAt),
  };
}

export async function listExpenses(ctx: HouseholdContext, input: PageQuery): Promise<Page<Expense>> {
  const rows = await findExpenses(ctx.db, input);
  return toPage(rows, input, toExpense);
}
