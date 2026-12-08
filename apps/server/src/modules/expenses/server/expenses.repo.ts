import { jsonArrayFrom } from "kysely/helpers/postgres";
import type { PageQuery } from "@fogarr/core/contract";
import { keysetPage, type TenantDb } from "@/core/db";

// Consultas del módulo (Kysely). Siempre con `ctx.db` (acotado al hogar), nunca con el
// cliente sin acotar.
export function findExpenses(db: TenantDb, query: PageQuery) {
  return keysetPage(
    db
      .selectFrom("expenses_expense")
      .select([
        "expenses_expense.id",
        "expenses_expense.description",
        "expenses_expense.amountCents",
        "expenses_expense.currency",
        "expenses_expense.date",
        "expenses_expense.categoryId",
        "expenses_expense.paidByMemberId",
        "expenses_expense.splitStrategy",
        "expenses_expense.createdAt",
      ])
      .select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom("expenses_split")
            .select(["expenses_split.memberId", "expenses_split.amountCents"])
            .whereRef("expenses_split.expenseId", "=", "expenses_expense.id")
            .orderBy("expenses_split.memberId", "asc"),
        ).as("splits"),
      ),
    {
      table: "expenses_expense",
      orderBy: [
        { column: "date", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      query,
    },
  ).execute();
}

export async function findExpensesByIds(db: TenantDb, ids: string[]) {
  if (ids.length === 0) return [];
  return db.selectFrom("expenses_expense").select(["id", "description", "date"]).where("id", "in", ids).execute();
}
