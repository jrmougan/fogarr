import type { EntityResolver } from "@/core/kernel";
import { findBudgetsByIds } from "./budgets.service";
import { findExpensesByIds } from "./expenses.repo";
import { findSettlementsByIds } from "./settlements.service";

// Resolutores de entidades: título y subtítulo para pintar una `EntityRef` (el `href`
// sale del descriptor). Aplican la visibilidad: lo que el miembro no ve, no se resuelve.
export const resolveExpenses: EntityResolver = async (ctx, ids) => {
  if (!ctx.can("expenses.expense.read")) return [];
  const rows = await findExpensesByIds(ctx.db, ids);
  return rows.map((row) => ({ id: row.id, title: row.description, subtitle: row.date }));
};

/** Liquidaciones: «deudor → receptor» y la fecha del pago. */
export const resolveSettlements: EntityResolver = async (ctx, ids) => {
  if (!ctx.can("expenses.settlement.read")) return [];
  return findSettlementsByIds(ctx.db, ids);
};

/**
 * Categorías PERSONALIZADAS del hogar. Las de sistema no son entidades del hogar (su nombre
 * depende del idioma de quien mira y un resolutor no lo conoce): no se resuelven.
 */
export const resolveCategories: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("expenses.category.read")) return [];
  const rows = await ctx.db.selectFrom("expenses_category").select(["id", "name", "key", "emoji"]).where("id", "in", ids).where("isSystem", "=", false).execute();
  return rows.map((row) => ({ id: row.id, title: row.name ?? row.key, subtitle: row.emoji }));
};

/** Series recurrentes: su descripción y la próxima fecha. */
export const resolveRecurringSeries: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("expenses.recurring.read")) return [];
  const rows = await ctx.db.selectFrom("expenses_recurring_series").select(["id", "description", "nextRunDate"]).where("id", "in", ids).execute();
  return rows.map((row) => ({ id: row.id, title: row.description, subtitle: row.nextRunDate }));
};

/**
 * Presupuestos: una regla se titula con su categoría personalizada. El de una categoría de
 * sistema no se resuelve (su nombre depende del idioma de quien mira, igual que arriba).
 */
export const resolveBudgets: EntityResolver = async (ctx, ids) => {
  if (!ctx.can("expenses.budget.read")) return [];
  const rules = await findBudgetsByIds(ctx.db, ids);
  if (rules.length === 0) return [];
  const categories = await ctx.db.selectFrom("expenses_category").select(["id", "name", "key"]).where("id", "in", rules.map((rule) => rule.categoryId)).where("isSystem", "=", false).execute();
  const names = new Map(categories.map((category) => [category.id, category.name ?? category.key]));
  return rules.flatMap((rule) => {
    const title = names.get(rule.categoryId);
    return title === undefined ? [] : [{ id: rule.id, title, subtitle: rule.validFrom.slice(0, 7) }];
  });
};
