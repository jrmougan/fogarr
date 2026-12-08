import type { EntityResolver } from "@/core/kernel";
import { plainDateFromDb } from "@/core/db";
import { findExpensesByIds } from "./expenses.repo";

// Resolutores de entidades: título y subtítulo para pintar una `EntityRef` (el `href`
// sale del descriptor). Aplican la visibilidad: lo que el miembro no ve, no se resuelve.
export const resolveExpenses: EntityResolver = async (ctx, ids) => {
  const rows = await findExpensesByIds(ctx.db, ids);
  return rows.map((row) => ({ id: row.id, title: row.description, subtitle: plainDateFromDb(row.date) }));
};

/** TODO(expenses): resolutor real de las entidades que aún no tienen modelo. */
export const resolveNothingYet: EntityResolver = async () => [];
