import { z } from "zod";
import { openEnum } from "@fogarr/core/lib/open-enum";

/** Estrategias de reparto (docs/spec/02-gastos.md, apartado 4.1). */
export const EXPENSE_SPLIT_STRATEGIES = ["EQUAL", "CUSTOM", "EXCLUSIVE", "ITEMIZED", "PERCENT", "SHARES"] as const;
export type ExpenseSplitStrategy = (typeof EXPENSE_SPLIT_STRATEGIES)[number];

export const EXPENSE_SETTLEMENT_METHODS = ["CASH", "BIZUM", "TRANSFER", "OTHER"] as const;

/** Ajustes del módulo por hogar (`core_household_module.settings`). */
export const expensesSettingsSchema = z.object({
  defaultSplitStrategy: z.enum(["EQUAL", "SHARES"]),
  settlementMethods: z.array(z.enum(EXPENSE_SETTLEMENT_METHODS)),
  costCategoryMap: z.record(z.string(), z.string()),
});
export type ExpensesSettings = z.infer<typeof expensesSettingsSchema>;

export const EXPENSES_DEFAULT_SETTINGS: ExpensesSettings = {
  defaultSplitStrategy: "EQUAL",
  settlementMethods: ["CASH", "BIZUM", "TRANSFER", "OTHER"],
  costCategoryMap: {},
};

/** Parte de un reparto: una fila por participante. */
export const expenseSplitSchema = z.object({
  memberId: z.string(),
  amountCents: z.number().int().min(0),
});
export type ExpenseSplit = z.infer<typeof expenseSplitSchema>;

/** Gasto tal como lo devuelve la API: importes en céntimos y fecha civil. */
export const expenseSchema = z.object({
  id: z.string(),
  description: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  date: z.string(),
  categoryId: z.string(),
  paidByMemberId: z.string(),
  splitStrategy: openEnum(EXPENSE_SPLIT_STRATEGIES),
  splits: z.array(expenseSplitSchema),
  createdAt: z.string(),
});
export type Expense = z.infer<typeof expenseSchema>;

// TODO(expenses): createExpenseSchema, liquidaciones, ticket y líneas, categorías,
// presupuestos y recurrentes (docs/spec/02-gastos.md, apartados 4 y 5).
