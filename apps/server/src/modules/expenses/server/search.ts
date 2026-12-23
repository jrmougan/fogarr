import type { SearchProvider } from "@/core/kernel";
import { startsWithRank } from "@/core/search";
import { expenseTextMatches } from "./expenses.repo";

// Búsqueda del módulo (RF-GAS-62): gastos por su descripción o por una línea de su ticket. El
// resultado es siempre el GASTO, una vez. Los importes no se buscan ni se enseñan.

export const expensesSearch: SearchProvider = {
  entities: {
    expense: "searched",
    settlement: { omitted: "no tiene texto propio: son dos miembros, una fecha y un importe" },
    recurringSeries: { omitted: "sus gastos llevan la misma descripción y ya se encuentran" },
    budget: { omitted: "es un importe por categoría, sin texto propio" },
    category: { omitted: "es un ajuste: por ella se filtra en la lista de gastos" },
    receiptReview: { omitted: "es un paso del gasto, que ya se encuentra" },
  },

  async search(ctx, query, limit, { translate }) {
    if (!ctx.can("expenses.expense.read") || query.words.length === 0) return [];
    const rows = await ctx.db
      .selectFrom("expenses_expense")
      .innerJoin("expenses_category", "expenses_category.id", "expenses_expense.categoryId")
      .select(["expenses_expense.id", "expenses_expense.description", "expenses_category.name as categoryName", "expenses_category.key as categoryKey", "expenses_category.isSystem"])
      .where((eb) => expenseTextMatches(eb, query))
      .orderBy((eb) => startsWithRank(eb, "expenses_expense.description", query))
      .orderBy("expenses_expense.date", "desc")
      .orderBy("expenses_expense.id", "desc")
      .limit(limit)
      .execute();
    return rows.map((row) => ({
      ref: { moduleId: "expenses", entityType: "expense", entityId: row.id },
      title: row.description,
      subtitle: row.isSystem ? translate(`expenses.systemCategory.${row.categoryKey}`) : (row.categoryName ?? row.categoryKey),
    }));
  },

  moreHref: (text) => `/expenses?q=${encodeURIComponent(text)}`,
};
