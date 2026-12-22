import { COST_EXPENSE_FIXED, NotFoundError, PolicyError, type EntityRef } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import { getAttachment } from "@/core/attachments";
import { countDocumentsOf } from "@/core/documents";
import type { Translate } from "@/core/i18n";
import type { CostProvider, HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { loadEffectiveCategories } from "./categories.service";
import { ExpenseInputError, requireActiveHousehold } from "./errors";
import { findExpense, findExpenseIdByOrigin, findExpensesWithSplits, originOf, type ExpenseRow } from "./expenses.repo";
import { canEditExpense, canRemoveExpense, createExpense, removeExpense, splitSummary, updateExpense } from "./expenses.service";
import { lockExpenseAndOrigin } from "./locks";
import { loadMembers } from "./members";
import { readSettings } from "./settings.service";

// Gastos como proveedor de costes del núcleo (docs/spec/02-gastos.md, RF-GAS-57 y apartado
// 8.1). Lo llama SOLO `@/core/costs`, dentro de su transacción y con la clave del origen
// tomada. Todo pasa por los servicios normales del módulo: un gasto nacido de un coste tiene
// las mismas reglas, asiento, evento y actividad que cualquier otro.

/** Los servicios devuelven el gasto con sus textos; el núcleo solo quiere su id, así que no se traducen. */
const untranslated: Translate = (key) => key;

const NO_ORIGIN = { originModule: null, originType: null, originId: null } as const;

/**
 * Categoría del gasto: la que fijen los ajustes del hogar para esa sugerencia, la del conjunto
 * efectivo con esa clave o, si no, ninguna (el alta pone `other`).
 */
async function categoryFor(ctx: HouseholdContext, hint: string | null): Promise<string | undefined> {
  if (hint === null) return undefined;
  const [{ costCategoryMap }, categories] = [await readSettings(ctx), await loadEffectiveCategories(ctx.db)];
  const mapped = Object.hasOwn(costCategoryMap, hint) ? costCategoryMap[hint] : undefined;
  return (categories.find((category) => category.id === mapped) ?? categories.find((category) => category.key === hint))?.id;
}

/** El ticket del gasto: el primer adjunto que sea una imagen (un PDF solo se enlaza). */
async function firstImage(ctx: HouseholdContext, attachmentIds: readonly string[]): Promise<string | undefined> {
  for (const id of attachmentIds) if ((await getAttachment(ctx, id)).mimeType === "image/webp") return id;
  return undefined;
}

/** Última confirmación de un pago en el hogar, o `null`. */
async function lastSettledAt(db: TenantDb): Promise<Date | null> {
  const row = await db
    .selectFrom("expenses_settlement")
    .select("resolvedAt")
    .where("status", "=", "CONFIRMED")
    .where("resolvedAt", "is not", null)
    .orderBy("resolvedAt", "desc")
    .limit(1)
    .executeTakeFirst();
  return row?.resolvedAt ?? null;
}

/** «Liquidado» (apartado 8.1): hay en el hogar un pago confirmado después de crearse el gasto. */
const isSettled = (row: Pick<ExpenseRow, "createdAt">, settledAt: Date | null): boolean => settledAt !== null && settledAt.getTime() > row.createdAt.getTime();

async function splitAsRejection<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ExpenseInputError && error.code.startsWith("SPLIT_")) throw new PolicyError(COST_EXPENSE_FIXED, "El reparto del gasto no se puede recalcular");
    throw error;
  }
}

export const costProvider: CostProvider = {
  async create(ctx, cost, attachmentIds) {
    // Antes de mirar si ya existe: el rechazo es el mismo haya gasto o no.
    requirePermission(ctx, "expenses.expense.create");
    requireActiveHousehold(ctx);
    const existing = await findExpenseIdByOrigin(ctx.db, cost.source);
    if (existing !== null) return { providerRefId: existing, existed: true };

    // Enlazar adjuntos tiene su propio permiso: se comprueba antes de escribir nada.
    if (attachmentIds.length > 0) requirePermission(ctx, "core.attachment.upload");
    const [categoryId, receiptId] = [await categoryFor(ctx, cost.categoryHint), await firstImage(ctx, attachmentIds)];
    const source: EntityRef = { moduleId: cost.source.moduleId, entityType: cost.source.entityType, entityId: cost.source.entityId };
    const expense = await createExpense(
      ctx,
      {
        description: cost.description,
        amountCents: cost.amountCents,
        date: cost.date,
        ...(categoryId === undefined ? {} : { categoryId }),
        ...(cost.paidByMemberId === null ? {} : { paidByMemberId: cost.paidByMemberId }),
        ...(receiptId === undefined ? {} : { receipt: { attachmentId: receiptId } }),
      },
      untranslated,
      { origin: source, attachmentIds },
    );
    return { providerRefId: expense.id, existed: false };
  },

  async claim(ctx, providerRefId) {
    requirePermission(ctx, "expenses.expense.updateOwn");
    requireActiveHousehold(ctx);
    const row = (await lockExpenseAndOrigin(ctx.db, providerRefId)) && (await findExpense(ctx.db, providerRefId));
    if (!row) throw new NotFoundError("Gasto no encontrado");
    if (row.createdByMemberId !== ctx.member.id) requirePermission(ctx, "expenses.expense.update");
    const { amountCents, currency, date, description, paidByMemberId } = row;
    return { amountCents, currency, date, description, paidByMemberId, origin: originOf(row) };
  },

  async update(ctx, providerRefId, changes) {
    const { amountCents, date, description, paidByMemberId } = changes;
    if ([amountCents, date, description, paidByMemberId].every((value) => value === undefined)) return;
    // Sin `split`: el reparto se recalcula con la estrategia guardada (RF-GAS-17). Si no se puede
    // (el único beneficiario salió, o una línea del ticket quedaría negativa), se rechaza: quien
    // edita el repostaje no puede arreglar ese reparto, y su cambio no debe perderse.
    await splitAsRejection(() => updateExpense(
      ctx,
      {
        expenseId: providerRefId,
        ...(amountCents === undefined ? {} : { amountCents }),
        ...(date === undefined ? {} : { date }),
        ...(description === undefined ? {} : { description }),
        ...(paidByMemberId === undefined ? {} : { paidByMemberId }),
      },
      untranslated,
    ));
  },

  async remove(ctx, providerRefId, options = {}) {
    return ctx.db.transaction(async (tx) => {
      const locked = await lockExpenseAndOrigin(tx, providerRefId);
      const row = locked && (await findExpense(tx, providerRefId));
      if (!row) return { deleted: false };
      const inTx: HouseholdContext = { ...ctx, db: tx };
      if (!options.keep && canRemoveExpense(ctx, row) && !isSettled(row, await lastSettledAt(tx))) {
        await removeExpense(inTx, { expenseId: row.id });
        return { deleted: true };
      }
      // Se conserva como un gasto cualquiera: ni su importe ni su asiento cambian.
      await tx.updateTable("expenses_expense").set({ ...NO_ORIGIN, updatedAt: ctx.now }).where("id", "=", row.id).execute();
      return { deleted: false };
    });
  },

  async release(ctx, source) {
    return ctx.db.transaction(async (tx) => {
      const id = await findExpenseIdByOrigin(tx, source);
      if (id === null || !(await lockExpenseAndOrigin(tx, id))) return { released: false };
      await tx.updateTable("expenses_expense").set({ ...NO_ORIGIN, updatedAt: ctx.now }).where("id", "=", id).execute();
      return { released: true };
    });
  },

  async describe(ctx, providerRefIds, t) {
    if (providerRefIds.length === 0 || !ctx.can("expenses.expense.read")) return [];
    const rows = await findExpensesWithSplits(ctx.db, providerRefIds);
    if (rows.length === 0) return [];
    const members = new Map((await loadMembers(ctx.db)).map((member) => [member.id, member]));
    const [settledAt, documents] = [await lastSettledAt(ctx.db), await countDocumentsOf(ctx.db, { moduleId: "expenses", entityType: "expense" }, rows.map((row) => row.id))];
    return rows.map((row) => ({
      providerRefId: row.id,
      href: `/expenses/${row.id}`,
      editHref: canEditExpense(ctx, row) ? `/expenses/${row.id}/edit` : null,
      settled: isSettled(row, settledAt),
      splitSummary: splitSummary(row, members, t),
      // Con la misma condición que `remove`: si el gasto se fuera a conservar, sus documentos también.
      documentCount: canRemoveExpense(ctx, row) && !isSettled(row, settledAt) ? (documents.get(row.id) ?? 0) : 0,
    }));
  },
};
