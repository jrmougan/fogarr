import type { Page } from "@fogarr/core/contract";
import { ConflictError, DeniedError, NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { truncate } from "@fogarr/core/lib/text";
import { anyOverlap } from "@fogarr/module-expenses/domain/budgets";
import {
  CATEGORY_NAME_MAX,
  duplicateCategoryKey,
  effectiveCategories,
  newCategoryKey,
  normalizeCategoryAppearance,
} from "@fogarr/module-expenses/domain/categories";
import type { Category, CategoryCreateInput, CategoryUpdateInput } from "@fogarr/module-expenses/domain/types";
import type { TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError, fromDomain, isUniqueViolation, requireActiveHousehold } from "./errors";
import { budgetLockKey } from "./locks";

// Categorías (docs/spec/02-gastos.md, RF-GAS-44 a RF-GAS-46). `expenses_category` es un
// catálogo: `ctx.db` lee las filas de sistema (hogar nulo) y las del hogar, y solo escribe
// las del hogar.

const COLUMNS = ["id", "householdId", "isSystem", "key", "name", "emoji", "icon", "hex", "sortOrder"] as const;

export interface CategoryRow {
  id: string;
  householdId: string | null;
  isSystem: boolean;
  key: string;
  name: string | null;
  emoji: string;
  icon: string;
  hex: string;
  sortOrder: number;
}

/** Todas las categorías que ve el hogar: las de sistema y las suyas, sin resolver. */
export function loadCategoryRows(db: TenantDb): Promise<CategoryRow[]> {
  return db.selectFrom("expenses_category").select(COLUMNS).execute();
}

/** Conjunto efectivo del hogar (RF-GAS-44): el que vale para asignar una categoría a un gasto. */
export async function loadEffectiveCategories(db: TenantDb): Promise<CategoryRow[]> {
  return effectiveCategories(await loadCategoryRows(db));
}

/** Nombre para mostrar: el de las de sistema se traduce por su `key` (RF-GAS-44 CA3). */
export function categoryName(row: Pick<CategoryRow, "isSystem" | "key" | "name">, t: Translate): string {
  return row.isSystem ? t(`expenses.systemCategory.${row.key}`) : (row.name ?? row.key);
}

function toCategory(row: CategoryRow, t: Translate): Category {
  return {
    id: row.id,
    key: row.key,
    name: categoryName(row, t),
    emoji: row.emoji,
    icon: row.icon,
    hex: row.hex,
    sortOrder: row.sortOrder,
    isSystem: row.isSystem,
    editable: !row.isSystem,
  };
}

const duplicateKey = () => new PolicyError("DUPLICATE_KEY", "Ya existe una categoría con esa clave en el hogar");
const systemCategory = () => new DeniedError("SYSTEM_CATEGORY", "Las categorías de sistema no se pueden cambiar");
const UNIQUE_KEY = "expenses_category_householdId_key_key";
const RESTRICTED: ReadonlySet<unknown> = new Set(["23001", "23503"]);

/** Las personalizadas van siempre detrás de la última que ve el hogar (RF-GAS-44 CA2). */
const nextSortOrder = (rows: readonly CategoryRow[]) => Math.max(0, ...rows.map((row) => row.sortOrder)) + 1;

export async function listCategories(ctx: HouseholdContext, t: Translate): Promise<Page<Category>> {
  return { items: (await loadEffectiveCategories(ctx.db)).map((row) => toCategory(row, t)), nextCursor: null };
}

async function insertCategory(tx: TenantDb, ctx: HouseholdContext, row: Omit<CategoryRow, "householdId" | "isSystem">): Promise<void> {
  try {
    await tx
      .insertInto("expenses_category")
      .values({ ...row, isSystem: false, createdAt: ctx.now, updatedAt: ctx.now })
      .execute();
  } catch (error) {
    // Dos altas simultáneas con el mismo nombre: la segunda choca con el índice único.
    if (isUniqueViolation(error, UNIQUE_KEY)) throw duplicateKey();
    throw error;
  }
}

/** Crea una categoría personalizada (RF-GAS-45). La `key` sale del nombre y ya no cambia. */
export async function createCategory(ctx: HouseholdContext, input: CategoryCreateInput, t: Translate): Promise<Category> {
  requirePermission(ctx, "expenses.category.manage");
  requireActiveHousehold(ctx);
  const appearance = fromDomain(() => normalizeCategoryAppearance(input));
  const key = fromDomain(() => newCategoryKey(appearance.name));
  return ctx.db.transaction(async (tx) => {
    const rows = await loadCategoryRows(tx);
    if (rows.some((row) => !row.isSystem && row.key === key)) throw duplicateKey();
    const row = { id: createId(), key, ...appearance, sortOrder: nextSortOrder(rows) };
    await insertCategory(tx, ctx, row);
    return toCategory({ ...row, householdId: ctx.householdId, isSystem: false }, t);
  });
}

/** Cambia el aspecto de una categoría personalizada: nombre, emoji, icono y color (RF-GAS-45). */
export async function updateCategory(ctx: HouseholdContext, input: CategoryUpdateInput & { categoryId: string }, t: Translate): Promise<Category> {
  requirePermission(ctx, "expenses.category.manage");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    const row = (await loadCategoryRows(tx)).find((candidate) => candidate.id === input.categoryId);
    if (!row) throw new NotFoundError("Categoría no encontrada");
    if (row.isSystem) throw systemCategory();
    if (input.name === undefined && input.emoji === undefined && input.icon === undefined && input.hex === undefined) {
      throw new ExpenseInputError("NOTHING_TO_UPDATE", "No hay nada que cambiar");
    }
    const appearance = fromDomain(() =>
      normalizeCategoryAppearance({ name: input.name ?? row.name ?? "", emoji: input.emoji ?? row.emoji, icon: input.icon ?? row.icon, hex: input.hex ?? row.hex }),
    );
    await tx.updateTable("expenses_category").set({ ...appearance, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    return toCategory({ ...row, ...appearance }, t);
  });
}

/** Reordena las personalizadas (RF-GAS-45 CA5): hay que enviar exactamente sus identificadores. */
export async function reorderCategories(ctx: HouseholdContext, input: { ids: string[] }, t: Translate): Promise<Page<Category>> {
  requirePermission(ctx, "expenses.category.manage");
  requireActiveHousehold(ctx);
  await ctx.db.transaction(async (tx) => {
    const rows = await loadCategoryRows(tx);
    const custom = new Set(rows.filter((row) => !row.isSystem).map((row) => row.id));
    const wanted = new Set(input.ids);
    if (wanted.size !== input.ids.length || wanted.size !== custom.size || input.ids.some((id) => !custom.has(id))) {
      throw new ExpenseInputError("INVALID_ORDER", "El orden debe incluir exactamente las categorías personalizadas del hogar");
    }
    const base = Math.max(0, ...rows.filter((row) => row.isSystem).map((row) => row.sortOrder));
    for (const [index, id] of input.ids.entries()) {
      await tx.updateTable("expenses_category").set({ sortOrder: base + 1 + index, updatedAt: ctx.now }).where("id", "=", id).execute();
    }
  });
  return listCategories(ctx, t);
}

/** Duplica una categoría, también una de sistema (RF-GAS-45 CA4): «<nombre> (copia)», `<key>-copia`. */
export async function duplicateCategory(ctx: HouseholdContext, input: { categoryId: string }, t: Translate): Promise<Category> {
  requirePermission(ctx, "expenses.category.manage");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    const rows = await loadCategoryRows(tx);
    const source = rows.find((candidate) => candidate.id === input.categoryId);
    if (!source) throw new NotFoundError("Categoría no encontrada");
    const suffix = t("expenses.category.copySuffix");
    const name = `${truncate(categoryName(source, t), CATEGORY_NAME_MAX - suffix.length - 1)} ${suffix}`;
    const taken = new Set(rows.filter((row) => !row.isSystem).map((row) => row.key));
    const row = { id: createId(), key: duplicateCategoryKey(source.key, taken), name, emoji: source.emoji, icon: source.icon, hex: source.hex, sortOrder: nextSortOrder(rows) };
    await insertCategory(tx, ctx, row);
    return toCategory({ ...row, householdId: ctx.householdId, isSystem: false }, t);
  });
}

/**
 * Borra una categoría personalizada reasignando a otra sus gastos, sus series recurrentes y
 * sus presupuestos (RF-GAS-46), todo en una transacción. El destino es obligatorio, distinto
 * y visible en el hogar una vez borrada esta. Si el destino ya tiene un presupuesto en algún
 * mes en el que también lo tiene la categoría borrada, 409 `BUDGET_CONFLICT` sin cambiar
 * nada: los importes nunca se suman ni se pisan (CA2).
 */
export async function removeCategory(ctx: HouseholdContext, input: { categoryId: string; reassignTo?: string | undefined }, t: Translate): Promise<{ id: string }> {
  requirePermission(ctx, "expenses.category.manage");
  requireActiveHousehold(ctx);
  try {
    return await ctx.db.transaction(async (tx) => {
      const rows = await loadCategoryRows(tx);
      const row = rows.find((candidate) => candidate.id === input.categoryId);
      if (!row) throw new NotFoundError("Categoría no encontrada");
      if (row.isSystem) throw systemCategory();
      if (!input.reassignTo) throw new ExpenseInputError("REASSIGN_REQUIRED", "Hay que elegir la categoría de destino");
      if (input.reassignTo === row.id) throw new ExpenseInputError("REASSIGN_SELF", "La categoría de destino debe ser otra");
      const target = effectiveCategories(rows.filter((candidate) => candidate.id !== row.id)).find((candidate) => candidate.id === input.reassignTo);
      if (!target) throw new ExpenseInputError("TARGET_NOT_FOUND", "La categoría de destino no existe en este hogar");

      // Las reglas de las dos categorías se bloquean antes de comparar, con la misma clave que
      // `setBudget` y `removeBudget` (en orden fijo, para no interbloquearse con otro borrado):
      // un presupuesto fijado a la vez en el destino espera y ve las reglas ya movidas; uno
      // fijado en la categoría borrada espera y, después, recibe 404.
      for (const categoryId of [row.id, target.id].sort()) await tx.lockKey(budgetLockKey(categoryId));
      const budgets = await tx.selectFrom("expenses_budget").select(["categoryId", "validFrom", "validTo"]).where("categoryId", "in", [row.id, target.id]).forUpdate().execute();
      if (anyOverlap(budgets.filter((budget) => budget.categoryId === row.id), budgets.filter((budget) => budget.categoryId === target.id))) {
        throw new PolicyError("BUDGET_CONFLICT", "La categoría de destino ya tiene un presupuesto en los mismos meses");
      }

      await tx.updateTable("expenses_expense").set({ categoryId: target.id, updatedAt: ctx.now }).where("categoryId", "=", row.id).execute();
      await tx.updateTable("expenses_recurring_series").set({ categoryId: target.id, updatedAt: ctx.now }).where("categoryId", "=", row.id).execute();
      await tx.updateTable("expenses_budget").set({ categoryId: target.id, updatedAt: ctx.now }).where("categoryId", "=", row.id).execute();
      await tx.deleteFrom("expenses_category").where("id", "=", row.id).execute();
      await emit(
        ctx,
        "expenses.category.deleted",
        { categoryId: row.id, reassignedToId: target.id },
        { tx, summaryParams: { name: categoryName(row, t), target: target.isSystem ? { i18n: `expenses.systemCategory.${target.key}` } : categoryName(target, t) } },
      );
      return { id: row.id };
    });
  } catch (error) {
    // Un gasto, una serie o un presupuesto creados a la vez con esta categoría (clave ajena RESTRICT): se reintenta.
    // Desde PostgreSQL 18, `RESTRICT` responde 23001 y ya no 23503.
    if (RESTRICTED.has((error as { code?: unknown } | null)?.code)) throw new ConflictError("La categoría ha recibido gastos mientras se borraba");
    throw error;
  }
}
