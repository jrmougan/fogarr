import type { ExpressionBuilder } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type { EntityRef } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { chargesFor, type Guardianship, type SplitCharge } from "@fogarr/module-expenses/domain/guardians";
import { EMPTY_PURCHASE, purchaseSearchText, type Purchase } from "@fogarr/module-expenses/domain/purchase";
import type { SplitPart } from "@fogarr/module-expenses/domain/splits";
import { keysetPage, sumInt, type TenantDatabase, type TenantDb } from "@/core/db";
import type { SearchQuery } from "@/core/kernel";
import { matchesSearch, toSearchQuery } from "@/core/search";

// Consultas de gastos (Kysely). Siempre con `ctx.db` (acotado al hogar) o con la transacción
// que sale de él, nunca con el cliente sin acotar.

export interface ExpenseFilters {
  q?: string | undefined;
  categoryIds?: string[] | undefined;
  tagIds?: string[] | undefined;
  paidByMemberId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  /** «Con ticket» (RF-GAS-07): con imagen de ticket o con desglose. `false`: sin ninguno. */
  hasReceipt?: boolean | undefined;
  /** Módulo del que procede el gasto (RF-GAS-07, RF-GAS-57). */
  originModule?: string | undefined;
}

const EXPENSE_COLUMNS = [
  "expenses_expense.id",
  "expenses_expense.description",
  "expenses_expense.amountCents",
  "expenses_expense.currency",
  "expenses_expense.date",
  "expenses_expense.categoryId",
  "expenses_expense.paidByMemberId",
  "expenses_expense.createdByMemberId",
  "expenses_expense.splitStrategy",
  "expenses_expense.notes",
  "expenses_expense.receiptAttachmentId",
  "expenses_expense.merchantName",
  "expenses_expense.merchantAddress",
  "expenses_expense.merchantTaxId",
  "expenses_expense.receiptNumber",
  "expenses_expense.purchaseTime",
  "expenses_expense.seriesId",
  "expenses_expense.occurrenceDate",
  "expenses_expense.originModule",
  "expenses_expense.originType",
  "expenses_expense.originId",
  "expenses_expense.createdAt",
  "expenses_expense.updatedAt",
] as const;

/**
 * El texto buscado en un gasto (RF-GAS-07, RF-GAS-62): cada palabra, en la descripción, en el
 * comercio, la dirección o el número de ticket, o en alguna línea de su ticket. Es la MISMA condición en la lista y en la búsqueda del hogar, cuyo «Ver más»
 * lleva a la lista.
 */
export function expenseTextMatches(eb: ExpressionBuilder<TenantDatabase, "expenses_expense">, query: SearchQuery) {
  if (query.words.length === 0) return eb.lit(false);
  return eb.and(
    query.words.map((word) => {
      const single = { text: word, words: [word] };
      return eb.or([
        matchesSearch(eb, { stored: ["expenses_expense.descriptionSearch", "expenses_expense.purchaseSearch"] }, single),
        eb(
          "expenses_expense.id",
          "in",
          eb
            .selectFrom("expenses_receipt_line_item")
            .select("expenses_receipt_line_item.expenseId")
            .where((line) => matchesSearch(line, { raw: ["expenses_receipt_line_item.description"] }, single)),
        ),
      ]);
    }),
  );
}

function selectExpenses(db: TenantDb) {
  return db
    .selectFrom("expenses_expense")
    .select(EXPENSE_COLUMNS)
    .select((eb) => [
      jsonArrayFrom(
        eb
          .selectFrom("expenses_split")
          .select(["expenses_split.memberId", "expenses_split.amountCents", "expenses_split.inputValue"])
          .whereRef("expenses_split.expenseId", "=", "expenses_expense.id"),
      ).as("splits"),
      jsonArrayFrom(
        eb
          .selectFrom("expenses_split_charge")
          .select(["expenses_split_charge.dependentMemberId", "expenses_split_charge.guardianMemberId", "expenses_split_charge.amountCents"])
          .whereRef("expenses_split_charge.expenseId", "=", "expenses_expense.id"),
      ).as("charges"),
      jsonArrayFrom(
        eb
          .selectFrom("expenses_expense_tag")
          .innerJoin("expenses_tag", "expenses_tag.id", "expenses_expense_tag.tagId")
          .select(["expenses_tag.id", "expenses_tag.name", "expenses_tag.color"])
          .whereRef("expenses_expense_tag.expenseId", "=", "expenses_expense.id")
          .orderBy("expenses_tag.nameNormalized", "asc"),
      ).as("tags"),
      eb
        .selectFrom("expenses_receipt_line_item")
        .select((count) => count.fn.countAll<number>().as("count"))
        .whereRef("expenses_receipt_line_item.expenseId", "=", "expenses_expense.id")
        .as("receiptLineCount"),
    ]);
}

export type ExpenseRow = Awaited<ReturnType<typeof findExpense>> & {};

/** Filtros del listado (RF-GAS-07), todos en el servidor. Las fechas llegan ya validadas. */
function matches(filters: ExpenseFilters) {
  return (eb: ExpressionBuilder<TenantDatabase, "expenses_expense">) => {
    const conditions = [];
    const text = toSearchQuery(filters.q ?? "");
    // Con lo escrito, no con sus palabras: un signo suelto no tiene ninguna y no debe devolverlo todo.
    if (filters.q?.trim()) conditions.push(expenseTextMatches(eb, text));
    if (filters.categoryIds?.length) conditions.push(eb("expenses_expense.categoryId", "in", filters.categoryIds));
    if (filters.paidByMemberId) conditions.push(eb("expenses_expense.paidByMemberId", "=", filters.paidByMemberId));
    if (filters.from) conditions.push(eb("expenses_expense.date", ">=", filters.from));
    if (filters.to) conditions.push(eb("expenses_expense.date", "<=", filters.to));
    if (filters.originModule) {
      // Los que vienen de un registro del módulo y los que se le han imputado (RF-NUC-174).
      const allocated = eb
        .selectFrom("core_cost")
        .select("core_cost.id")
        .where("core_cost.sourceModule", "=", "expenses")
        .where("core_cost.sourceType", "=", "expense")
        .whereRef("core_cost.sourceId", "=", "expenses_expense.id")
        .where("core_cost.subjectModule", "=", filters.originModule);
      conditions.push(eb.or([eb("expenses_expense.originModule", "=", filters.originModule), eb.exists(allocated)]));
    }
    if (filters.tagIds?.length) {
      const tagIds = filters.tagIds;
      conditions.push(
        eb.exists(
          eb
            .selectFrom("expenses_expense_tag")
            .select("expenses_expense_tag.id")
            .whereRef("expenses_expense_tag.expenseId", "=", "expenses_expense.id")
            .where("expenses_expense_tag.tagId", "in", tagIds),
        ),
      );
    }
    if (filters.hasReceipt !== undefined) {
      const withReceipt = eb.or([
        eb("expenses_expense.receiptAttachmentId", "is not", null),
        eb.exists(eb.selectFrom("expenses_receipt_line_item").select("expenses_receipt_line_item.id").whereRef("expenses_receipt_line_item.expenseId", "=", "expenses_expense.id")),
      ]);
      conditions.push(filters.hasReceipt ? withReceipt : eb.not(withReceipt));
    }
    return eb.and(conditions);
  };
}

/** Una página de gastos por fecha descendente (y, a igualdad, por `id`), con sus partes y etiquetas. */
export function findExpenses(db: TenantDb, filters: ExpenseFilters, query: { cursor?: string | undefined; limit?: number | undefined }) {
  return keysetPage(selectExpenses(db).where(matches(filters)), {
    table: "expenses_expense",
    orderBy: [
      { column: "date", direction: "desc" },
      { column: "id", direction: "desc" },
    ],
    query,
  }).execute();
}

/** Número de gastos que cumplen el filtro y su importe total, sin cargarlos (RF-GAS-07 CA3). */
export function summarizeExpenses(db: TenantDb, filters: ExpenseFilters) {
  return db
    .selectFrom("expenses_expense")
    .select((eb) => [eb.fn.countAll<number>().as("count"), sumInt(eb, "expenses_expense.amountCents").as("totalCents")])
    .where(matches(filters))
    .executeTakeFirstOrThrow();
}

export function findExpense(db: TenantDb, id: string) {
  return selectExpenses(db).where("expenses_expense.id", "=", id).executeTakeFirst();
}

/** Varios gastos por `id`, en una sola consulta y sin orden. */
export async function findExpensesWithSplits(db: TenantDb, ids: readonly string[]): Promise<ExpenseRow[]> {
  if (ids.length === 0) return [];
  return selectExpenses(db).where("expenses_expense.id", "in", ids).execute();
}

/** Los datos de la compra de una fila; `null` si no tiene ninguno. */
export function purchaseOf({ merchantName, merchantAddress, merchantTaxId, receiptNumber, purchaseTime }: Purchase): Purchase | null {
  const purchase = { merchantName, merchantAddress, merchantTaxId, receiptNumber, purchaseTime };
  return Object.values(purchase).some((value) => value !== null) ? purchase : null;
}

/** Las columnas de los datos de la compra, con la derivada para buscar. */
export const purchaseColumns = (purchase: Purchase | null) => ({ ...(purchase ?? EMPTY_PURCHASE), purchaseSearch: purchaseSearchText(purchase) });

/** Los demás gastos de esa fecha e importe con NIF y número de ticket, del más antiguo al más reciente. */
export function findTicketCandidates(db: TenantDb, expense: { id: string; date: string; amountCents: number }) {
  return db
    .selectFrom("expenses_expense")
    .select(["id", "merchantTaxId", "receiptNumber"])
    .where("date", "=", expense.date)
    .where("amountCents", "=", expense.amountCents)
    .where("id", "!=", expense.id)
    .where("merchantTaxId", "is not", null)
    .where("receiptNumber", "is not", null)
    .orderBy("createdAt")
    .orderBy("id")
    .execute();
}

/** De qué entidad de otro módulo procede el gasto (RF-GAS-57); `null` si se registró en Gastos. */
export function originOf(row: { originModule: string | null; originType: string | null; originId: string | null }): EntityRef | null {
  if (row.originModule === null || row.originType === null || row.originId === null) return null;
  return { moduleId: row.originModule as EntityRef["moduleId"], entityType: row.originType, entityId: row.originId };
}

/** El origen de un gasto, leído SIN bloquear (para saber qué clave tomar; véase `locks.ts`). */
export async function findExpenseOrigin(db: TenantDb, id: string): Promise<EntityRef | null> {
  const row = await db.selectFrom("expenses_expense").select(["originModule", "originType", "originId"]).where("id", "=", id).executeTakeFirst();
  return row ? originOf(row) : null;
}

/** El gasto que ya nació de ese origen, si lo hay (como mucho uno: índice único parcial). */
export async function findExpenseIdByOrigin(db: TenantDb, origin: EntityRef): Promise<string | null> {
  const row = await db
    .selectFrom("expenses_expense")
    .select("id")
    .where("originModule", "=", origin.moduleId)
    .where("originType", "=", origin.entityType)
    .where("originId", "=", origin.entityId)
    .executeTakeFirst();
  return row?.id ?? null;
}

/**
 * Bloquea la fila del gasto hasta el final de la transacción: dos ediciones simultáneas van de
 * una en una. Quien puede cambiar o borrar el gasto usa `lockExpenseAndOrigin` (`locks.ts`),
 * que toma antes la clave de su origen. Devuelve también su huella de importación (la lápida del borrado, RF-GAS-05 CA6).
 */
export function lockExpense(tx: TenantDb, id: string) {
  return tx.selectFrom("expenses_expense").select(["id", "importFingerprint"]).where("id", "=", id).forUpdate().executeTakeFirst();
}

export async function findExpensesByIds(db: TenantDb, ids: string[]) {
  if (ids.length === 0) return [];
  return db.selectFrom("expenses_expense").select(["id", "description", "date"]).where("id", "in", ids).execute();
}

/** Desglose del ticket de un gasto, por posición, con los asignados de cada línea (RF-GAS-33). */
export function findReceiptLines(db: TenantDb, expenseId: string) {
  return db
    .selectFrom("expenses_receipt_line_item")
    .select(["expenses_receipt_line_item.id", "expenses_receipt_line_item.position", "expenses_receipt_line_item.description", "expenses_receipt_line_item.quantity", "expenses_receipt_line_item.unitPriceCents", "expenses_receipt_line_item.totalCents"])
    .select((eb) =>
      jsonArrayFrom(
        eb
          .selectFrom("expenses_receipt_line_assignee")
          .select("expenses_receipt_line_assignee.memberId")
          .whereRef("expenses_receipt_line_assignee.lineItemId", "=", "expenses_receipt_line_item.id"),
      ).as("assignees"),
    )
    .where("expenses_receipt_line_item.expenseId", "=", expenseId)
    .orderBy("expenses_receipt_line_item.position", "asc")
    .execute();
}

export type ReceiptLineRow = Awaited<ReturnType<typeof findReceiptLines>>[number];

/**
 * Reparto completo de un gasto: la parte de cada uno y a quién se carga la de quien tiene tutores
 * (RF-GAS-19). Van siempre juntos: escribir el reparto y publicar el asiento piden los dos.
 */
export interface ExpenseShares {
  parts: readonly SplitPart[];
  charges: readonly SplitCharge[];
}

/** Un reparto con los tutores dados: los de hoy (`loadGuardians`) o, al editar, los de `guardiansForEdit`. */
export const sharesOf = (parts: readonly SplitPart[], guardians: Guardianship): ExpenseShares => ({ parts, charges: chargesFor(parts, guardians) });

/** Filas por sentencia: muy por debajo del tope de parámetros de PostgreSQL. */
const SHARE_ROWS = 2000;

/** Escribe el reparto de gastos RECIÉN CREADOS. ÚNICO sitio del servidor que inserta partes y cargos. */
export async function insertShares(tx: TenantDb, expenses: ReadonlyArray<{ id: string; shares: ExpenseShares }>, now: Date): Promise<void> {
  const splits = expenses.flatMap(({ id: expenseId, shares }) =>
    shares.parts.map((part) => ({ id: createId(), expenseId, memberId: part.memberId, amountCents: part.amountCents, inputValue: part.inputValue, createdAt: now, updatedAt: now })),
  );
  for (let start = 0; start < splits.length; start += SHARE_ROWS) await tx.insertInto("expenses_split").values(splits.slice(start, start + SHARE_ROWS)).execute();
  const charges = expenses.flatMap(({ id: expenseId, shares }) =>
    shares.charges.map((charge) => ({ id: createId(), expenseId, dependentMemberId: charge.dependentMemberId, guardianMemberId: charge.guardianMemberId, amountCents: charge.amountCents, createdAt: now })),
  );
  for (let start = 0; start < charges.length; start += SHARE_ROWS) await tx.insertInto("expenses_split_charge").values(charges.slice(start, start + SHARE_ROWS)).execute();
}

/** Sustituye el reparto de un gasto: partes y cargos. */
export async function replaceShares(tx: TenantDb, expenseId: string, shares: ExpenseShares, now: Date): Promise<void> {
  await tx.deleteFrom("expenses_split").where("expenseId", "=", expenseId).execute();
  await tx.deleteFrom("expenses_split_charge").where("expenseId", "=", expenseId).execute();
  await insertShares(tx, [{ id: expenseId, shares }], now);
}

/** Sustituye las etiquetas de un gasto. */
export async function writeTags(tx: TenantDb, expenseId: string, tagIds: readonly string[], now: Date): Promise<void> {
  await tx.deleteFrom("expenses_expense_tag").where("expenseId", "=", expenseId).execute();
  if (tagIds.length === 0) return;
  await tx
    .insertInto("expenses_expense_tag")
    .values(tagIds.map((tagId) => ({ id: createId(), expenseId, tagId, createdAt: now })))
    .execute();
}
