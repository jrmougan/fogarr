import { ConflictError, NotFoundError, PolicyError, type EntityRef } from "@fogarr/core/kernel";
import { isPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import { DEFAULT_CATEGORY_KEY, searchText } from "@fogarr/module-expenses/domain/categories";
import { latestExpenseDate } from "@fogarr/module-expenses/domain/policy";
import { computeSplit, defaultSplit, MAX_AMOUNT_CENTS, recalculateSplit, type SplitInput, type SplitPart } from "@fogarr/module-expenses/domain/splits";
import type { Expense, ExpenseCreateInput, ExpenseListInput, ExpenseListOutput, ExpenseUpdateInput } from "@fogarr/module-expenses/domain/types";
import { link, listFor, unlink } from "@/core/attachments";
import { instantFromDb, toPage, type TenantDb } from "@/core/db";
import { emit, type ActivityChanges } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { loadEffectiveCategories } from "./categories.service";
import { ExpenseInputError, fromDomain, isUniqueViolation, requireActiveHousehold } from "./errors";
import { findExpense, findExpenses, lockExpense, summarizeExpenses, type ExpenseFilters, type ExpenseRow } from "./expenses.repo";
import { publishExpenseLedger } from "./ledger";
import { loadMembers, loadProfiles, type HouseholdMember } from "./members";
import { readSettings } from "./settings.service";
import { settlementsForTimeline } from "./settlements.service";

// Servicios de gastos (docs/spec/02-gastos.md, apartados 3.1 y 3.2): funciones públicas
// `(ctx, input) → resultado` que devuelven los tipos de salida del contrato, nunca filas de
// la base de datos. No conocen `Request`, cookies ni cabeceras. Toda escritura empieza por
// `requirePermission(ctx, …)` y ocurre en UNA transacción: gasto, partes, etiquetas, asiento
// del libro mayor y evento.

const DESCRIPTION_MAX = 200;
const NOTES_MAX = 2000;

export const expenseRef = (expenseId: string): EntityRef => ({ moduleId: "expenses", entityType: "expense", entityId: expenseId });

/** Resumen del reparto ya traducido (apartado 5: texto compuesto por el servidor). */
function splitSummary(row: ExpenseRow, members: ReadonlyMap<string, HouseholdMember>, t: Translate): string {
  const count = row.splits.length;
  const name = count === 1 ? (members.get(row.splits[0]?.memberId ?? "")?.displayName ?? "") : "";
  const key = `expenses.split.summary.${row.splitStrategy}`;
  const text = t(key, { count, name });
  return text === key ? t("expenses.split.summary.unknown", { count, name }) : text;
}

function toExpense(row: ExpenseRow, members: readonly HouseholdMember[], t: Translate): Expense {
  const byId = new Map(members.map((member) => [member.id, member]));
  const position = new Map(members.map((member, index) => [member.id, index]));
  return {
    id: row.id,
    description: row.description,
    amountCents: row.amountCents,
    currency: row.currency,
    date: row.date,
    categoryId: row.categoryId,
    paidByMemberId: row.paidByMemberId,
    createdByMemberId: row.createdByMemberId,
    splitStrategy: row.splitStrategy,
    // Siempre en orden canónico de miembros (RF-GAS-16).
    splits: [...row.splits]
      .sort((a, b) => (position.get(a.memberId) ?? 0) - (position.get(b.memberId) ?? 0))
      .map((split) => ({ memberId: split.memberId, amountCents: split.amountCents, inputValue: split.inputValue })),
    splitSummary: splitSummary(row, byId, t),
    notes: row.notes,
    tags: row.tags.map((tag) => ({ id: tag.id, name: tag.name, color: tag.color })),
    createdAt: instantFromDb(row.createdAt),
    updatedAt: instantFromDb(row.updatedAt),
  };
}

function plainDate(value: string): string {
  if (!isPlainDate(value)) throw new ExpenseInputError("INVALID_DATE", "La fecha debe ser una fecha civil YYYY-MM-DD");
  return value;
}

/** Listado paginado por cursor con filtros y resumen calculados en el servidor (RF-GAS-07). */
export async function listExpenses(ctx: HouseholdContext, input: ExpenseListInput, t: Translate): Promise<ExpenseListOutput> {
  const filters = {
    q: input.q,
    categoryIds: input.categoryIds,
    tagIds: input.tagIds,
    paidByMemberId: input.paidByMemberId,
    from: input.from === undefined ? undefined : plainDate(input.from),
    to: input.to === undefined ? undefined : plainDate(input.to),
  };
  const [rows, summary, members] = await Promise.all([findExpenses(ctx.db, filters, input), summarizeExpenses(ctx.db, filters), loadMembers(ctx.db)]);
  const page = toPage(rows, input, (row) => toExpense(row, members, t));
  const output: ExpenseListOutput = { ...page, summary: { count: summary.count, totalCents: summary.totalCents } };
  if (input.include === "settlements") output.settlements = await timelineSettlements(ctx, filters, input.cursor, page);
  return output;
}

/**
 * Pagos de la cronología que corresponden a ESTA página (RF-GAS-07): los de fecha posterior
 * a la del último gasto de la página (si hay más páginas) y no posterior a la del último
 * gasto de la página anterior (el cursor). Así cada pago sale en una sola página y el
 * cliente lo intercala por fecha. Al filtrar por texto, categoría o etiqueta no aparecen
 * (CA2); el filtro de pagador los limita a los que pagó ese miembro. El resumen cuenta solo
 * gastos (CA3). Quien no puede ver liquidaciones recibe la lista vacía.
 */
async function timelineSettlements(ctx: HouseholdContext, filters: ExpenseFilters, cursor: string | undefined, page: { items: Expense[]; nextCursor: string | null }) {
  if (!ctx.can("expenses.settlement.read")) return [];
  if (filters.q?.trim() || filters.categoryIds?.length || filters.tagIds?.length) return [];
  let upTo: string | undefined;
  if (cursor) {
    const previous = await ctx.db.selectFrom("expenses_expense").select("date").where("id", "=", cursor).executeTakeFirst();
    // Un cursor que no es de este hogar da una página vacía, también de pagos.
    if (!previous) return [];
    upTo = previous.date;
  }
  const after = page.nextCursor === null ? undefined : page.items.at(-1)?.date;
  return settlementsForTimeline(ctx, { after, upTo, from: filters.from, to: filters.to, fromMemberId: filters.paidByMemberId });
}

export async function getExpense(ctx: HouseholdContext, input: { expenseId: string }, t: Translate): Promise<Expense> {
  const [row, members] = await Promise.all([findExpense(ctx.db, input.expenseId), loadMembers(ctx.db)]);
  if (!row) throw new NotFoundError("Gasto no encontrado");
  return toExpense(row, members, t);
}

// ---------------------------------------------------------------------------------------
// Validación del contenido: cada causa, su código (RF-GAS-01 CA3)

function validDescription(value: string): string {
  const description = value.trim();
  if (description.length < 1 || Array.from(description).length > DESCRIPTION_MAX) {
    throw new ExpenseInputError("INVALID_DESCRIPTION", "La descripción debe tener entre 1 y 200 caracteres");
  }
  return description;
}

function validAmount(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_AMOUNT_CENTS) {
    throw new ExpenseInputError("INVALID_AMOUNT", "El importe debe ser un entero de céntimos mayor que cero");
  }
  return value;
}

/** Fecha civil del gasto: como mucho un día por delante de «hoy» en la zona del hogar (RF-GAS-02 CA3). */
function validDate(ctx: HouseholdContext, value: string): string {
  const date = plainDate(value);
  if (date > latestExpenseDate(todayIn(ctx.household.timezone, ctx.now))) throw new ExpenseInputError("INVALID_DATE", "La fecha no puede estar a más de un día en el futuro");
  return date;
}

function validNotes(value: string | null | undefined): string | null {
  const notes = value?.trim() ?? "";
  if (Array.from(notes).length > NOTES_MAX) throw new ExpenseInputError("INVALID_NOTES", "Las notas no pueden pasar de 2000 caracteres");
  return notes.length > 0 ? notes : null;
}

/** La categoría debe estar en el conjunto efectivo del hogar: una desconocida nunca se convierte en `other`. */
async function validCategory(tx: TenantDb, categoryId: string | undefined): Promise<string> {
  const categories = await loadEffectiveCategories(tx);
  const category = categoryId === undefined ? categories.find((candidate) => candidate.key === DEFAULT_CATEGORY_KEY) : categories.find((candidate) => candidate.id === categoryId);
  if (!category) throw new ExpenseInputError("INVALID_CATEGORY", "La categoría no existe en este hogar");
  return category.id;
}

/** Solo etiquetas del mismo hogar que el gasto (RF-GAS-47 CA2). */
async function validTags(tx: TenantDb, tagIds: readonly string[]): Promise<string[]> {
  const unique = [...new Set(tagIds)];
  if (unique.length === 0) return [];
  const found = await tx.selectFrom("expenses_tag").select("id").where("id", "in", unique).execute();
  if (found.length !== unique.length) throw new ExpenseInputError("INVALID_TAG", "Una etiqueta no existe en este hogar");
  return unique;
}

function validPayer(members: readonly HouseholdMember[], memberId: string): string {
  if (!members.some((member) => member.id === memberId && member.active)) throw new ExpenseInputError("INVALID_PAYER", "Quien paga debe ser un miembro activo del hogar");
  return memberId;
}

async function writeSplits(tx: TenantDb, expenseId: string, parts: readonly SplitPart[], now: Date): Promise<void> {
  await tx.deleteFrom("expenses_split").where("expenseId", "=", expenseId).execute();
  await tx
    .insertInto("expenses_split")
    .values(parts.map((part) => ({ id: createId(), expenseId, memberId: part.memberId, amountCents: part.amountCents, inputValue: part.inputValue, createdAt: now, updatedAt: now })))
    .execute();
}

async function writeTags(tx: TenantDb, expenseId: string, tagIds: readonly string[], now: Date): Promise<void> {
  await tx.deleteFrom("expenses_expense_tag").where("expenseId", "=", expenseId).execute();
  if (tagIds.length === 0) return;
  await tx
    .insertInto("expenses_expense_tag")
    .values(tagIds.map((tagId) => ({ id: createId(), expenseId, tagId, createdAt: now })))
    .execute();
}

async function reload(tx: TenantDb, expenseId: string, members: readonly HouseholdMember[], t: Translate): Promise<Expense> {
  const row = await findExpense(tx, expenseId);
  if (!row) throw new Error("El gasto recién escrito no aparece");
  return toExpense(row, members, t);
}

/**
 * ¿Es la misma alta que ya se guardó? (RF-GAS-01 CA6: reenviar un alta con el mismo `id` de
 * cliente devuelve el gasto existente). Se compara lo que la petición dice de forma
 * explícita; lo que dejó al valor por defecto (fecha, categoría, pagador, reparto) no
 * cuenta, porque el valor por defecto puede haber cambiado entre el primer envío y el reenvío.
 */
function sameCreation(existing: Expense, input: ExpenseCreateInput): boolean {
  if (existing.description !== input.description.trim() || existing.amountCents !== input.amountCents) return false;
  if (input.date !== undefined && existing.date !== input.date) return false;
  if (input.categoryId !== undefined && existing.categoryId !== input.categoryId) return false;
  if (input.paidByMemberId !== undefined && existing.paidByMemberId !== input.paidByMemberId) return false;
  if (input.notes !== undefined && existing.notes !== (input.notes?.trim() || null)) return false;
  if (input.tagIds !== undefined) {
    const tags = new Set(existing.tags.map((tag) => tag.id));
    if (tags.size !== new Set(input.tagIds).size || input.tagIds.some((id) => !tags.has(id))) return false;
  }
  if (input.split !== undefined) {
    if (existing.splitStrategy !== input.split.strategy) return false;
    const participants = new Set(existing.splits.map((split) => split.memberId));
    if (participants.size !== input.split.participants.length || input.split.participants.some((participant) => !participants.has(participant.memberId))) return false;
  }
  return true;
}

/**
 * Registra un gasto (RF-GAS-01): con solo descripción e importe vale, y el resto sale de los
 * valores por defecto (hoy en la zona del hogar, categoría `other`, paga quien registra,
 * reparto predeterminado del hogar). Gasto, partes, etiquetas, asiento y evento van en una
 * sola transacción; si las partes no suman el importe, se revierte todo.
 */
export async function createExpense(ctx: HouseholdContext, input: ExpenseCreateInput, t: Translate): Promise<Expense> {
  requirePermission(ctx, "expenses.expense.create");
  requireActiveHousehold(ctx);
  if (input.id !== undefined && !isClientId(input.id)) throw new ExpenseInputError("INVALID_ID", "El identificador de cliente no es un cuid2");
  const description = validDescription(input.description);
  const amountCents = validAmount(input.amountCents);
  const date = input.date === undefined ? todayIn(ctx.household.timezone, ctx.now) : validDate(ctx, input.date);
  const notes = validNotes(input.notes);
  const id = input.id ?? createId();

  /** El gasto que ya existe con ese `id` de cliente, si es la misma alta; si es otra cosa, 409. */
  const existingCreation = async (db: TenantDb): Promise<Expense | null> => {
    if (input.id === undefined) return null;
    const row = await findExpense(db, input.id);
    if (!row) return null;
    const existing = toExpense(row, await loadMembers(db), t);
    if (!sameCreation(existing, input)) throw new ConflictError("Ya existe un gasto con ese identificador y otro contenido", { reason: "expense-id-reused" });
    return existing;
  };

  try {
    return await ctx.db.transaction(async (tx) => {
      const repeated = await existingCreation(tx);
      if (repeated) return repeated;

      const members = await loadMembers(tx);
      const active = members.filter((member) => member.active).map((member) => member.id);
      const paidByMemberId = validPayer(members, input.paidByMemberId ?? ctx.member.id);
      const categoryId = await validCategory(tx, input.categoryId);
      const tagIds = await validTags(tx, input.tagIds ?? []);
      const parts = await fromDomainAsync(async () => {
        const split: SplitInput = input.split ?? defaultSplit((await readSettings(ctx, tx)).defaultSplitStrategy, await loadProfiles(tx, members));
        return { strategy: split.strategy, parts: computeSplit(amountCents, split, active) };
      });

      await tx
        .insertInto("expenses_expense")
        .values({
          id,
          description,
          descriptionSearch: searchText(description),
          amountCents,
          currency: ctx.household.currency,
          date,
          categoryId,
          paidByMemberId,
          createdByMemberId: ctx.member.id,
          splitStrategy: parts.strategy,
          notes,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })
        .execute();
      await writeSplits(tx, id, parts.parts, ctx.now);
      await writeTags(tx, id, tagIds, ctx.now);
      await publishExpenseLedger(tx, { id, amountCents, date, paidByMemberId, splits: parts.parts }, ctx.now);
      await emit(ctx, "expenses.expense.created", { expenseId: id, amountCents, paidByMemberId }, { tx, ref: expenseRef(id), summaryParams: { description } });
      return reload(tx, id, members, t);
    });
  } catch (error) {
    // Dos envíos simultáneos de la misma alta: el segundo choca con la clave primaria. Si es
    // la misma alta, se devuelve la que ganó; un `id` que ya usa otra cosa es un conflicto.
    if (!isUniqueViolation(error, "expenses_expense_pkey")) throw error;
    const repeated = await existingCreation(ctx.db);
    if (repeated) return repeated;
    throw new ConflictError("Ese identificador ya está en uso", { reason: "expense-id-reused" });
  }
}

async function fromDomainAsync<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    return fromDomain<T>(() => {
      throw error;
    });
  }
}

/**
 * Edita un gasto (RF-GAS-04). El cliente envía la ESTRATEGIA de reparto, no solo importes.
 *  - Cambiar solo quien paga no toca las partes, pero vuelve a publicar el asiento (CA1).
 *  - Cambiar el importe sin enviar reparto reaplica la estrategia guardada (CA2, RF-GAS-17).
 *  - Cambiar la fecha actualiza `postedDate` del asiento sin alterar importes (RF-GAS-02 CA2).
 * La fila se bloquea: dos ediciones simultáneas se aplican una detrás de otra y el asiento
 * corresponde siempre al estado final. Con `expectedUpdatedAt`, la segunda no pisa a la
 * primera: si el gasto cambió desde que el cliente lo cargó, 409 `EXPENSE_CONFLICT` (CA5).
 */
export async function updateExpense(ctx: HouseholdContext, input: ExpenseUpdateInput & { expenseId: string }, t: Translate): Promise<Expense> {
  requirePermission(ctx, "expenses.expense.updateOwn");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    if (!(await lockExpense(tx, input.expenseId))) throw new NotFoundError("Gasto no encontrado");
    const row = await findExpense(tx, input.expenseId);
    if (!row) throw new NotFoundError("Gasto no encontrado");
    // Un gasto registrado por otro miembro exige el permiso general (MEMBER o más).
    if (row.createdByMemberId !== ctx.member.id) requirePermission(ctx, "expenses.expense.update");
    if (input.expectedUpdatedAt !== undefined && new Date(input.expectedUpdatedAt).getTime() !== row.updatedAt.getTime()) {
      throw new PolicyError("EXPENSE_CONFLICT", "El gasto ha cambiado desde que se cargó", { updatedAt: instantFromDb(row.updatedAt) });
    }

    const members = await loadMembers(tx);
    const order = new Map(members.map((member, index) => [member.id, index]));
    const stored = [...row.splits].sort((a, b) => (order.get(a.memberId) ?? 0) - (order.get(b.memberId) ?? 0));

    const description = input.description === undefined ? row.description : validDescription(input.description);
    const amountCents = input.amountCents === undefined ? row.amountCents : validAmount(input.amountCents);
    const date = input.date === undefined || input.date === row.date ? row.date : validDate(ctx, input.date);
    const notes = input.notes === undefined ? row.notes : validNotes(input.notes);
    const categoryId = input.categoryId === undefined || input.categoryId === row.categoryId ? row.categoryId : await validCategory(tx, input.categoryId);
    const paidByMemberId = input.paidByMemberId === undefined || input.paidByMemberId === row.paidByMemberId ? row.paidByMemberId : validPayer(members, input.paidByMemberId);
    const tagIds = input.tagIds === undefined ? null : await validTags(tx, input.tagIds);

    let splitStrategy: string = row.splitStrategy;
    let parts: SplitPart[] | null = null;
    if (input.split !== undefined) {
      const split = input.split;
      // Pueden participar los miembros activos y quienes ya tenían parte en este gasto
      // (aunque hayan salido): editar un gasto antiguo no obliga a rehacer su reparto.
      const allowed = members.filter((member) => member.active || stored.some((part) => part.memberId === member.id)).map((member) => member.id);
      parts = fromDomain(() => computeSplit(amountCents, split, allowed));
      splitStrategy = split.strategy;
    } else if (amountCents !== row.amountCents) {
      const active = new Set(members.filter((member) => member.active).map((member) => member.id));
      parts = fromDomain(() => recalculateSplit(amountCents, row.splitStrategy, stored.map((part) => ({ ...part, active: active.has(part.memberId) }))));
    }

    const changes: ActivityChanges = {};
    const track = (field: string, from: unknown, to: unknown) => {
      if (from !== to) changes[field] = { from, to };
    };
    track("description", row.description, description);
    track("amountCents", row.amountCents, amountCents);
    track("date", row.date, date);
    track("categoryId", row.categoryId, categoryId);
    track("paidByMemberId", row.paidByMemberId, paidByMemberId);
    track("splitStrategy", row.splitStrategy, splitStrategy);
    const splitsChanged = parts !== null && JSON.stringify(parts.map((part) => [part.memberId, part.amountCents, part.inputValue])) !== JSON.stringify(stored.map((part) => [part.memberId, part.amountCents, part.inputValue]));
    const tagsChanged = tagIds !== null && JSON.stringify([...tagIds].sort()) !== JSON.stringify(row.tags.map((tag) => tag.id).sort());
    if (Object.keys(changes).length === 0 && !splitsChanged && !tagsChanged && notes === row.notes) return toExpense(row, members, t);

    await tx
      .updateTable("expenses_expense")
      .set({ description, descriptionSearch: searchText(description), amountCents, date, categoryId, paidByMemberId, splitStrategy: splitStrategy as typeof row.splitStrategy, notes, updatedAt: ctx.now })
      .where("id", "=", row.id)
      .execute();
    if (parts !== null && splitsChanged) await writeSplits(tx, row.id, parts, ctx.now);
    if (tagIds !== null && tagsChanged) await writeTags(tx, row.id, tagIds, ctx.now);
    await publishExpenseLedger(tx, { id: row.id, amountCents, date, paidByMemberId, splits: parts ?? stored }, ctx.now);
    await emit(ctx, "expenses.expense.updated", { expenseId: row.id }, { tx, ref: expenseRef(row.id), summaryParams: { description }, changes });
    return reload(tx, row.id, members, t);
  });
}

/**
 * Elimina un gasto con sus partes, sus vínculos de etiquetas y su asiento (RF-GAS-05): el
 * saldo se corrige solo. Sus adjuntos quedan sin enlace y los recoge la purga del núcleo.
 */
export async function removeExpense(ctx: HouseholdContext, input: { expenseId: string }): Promise<{ id: string }> {
  requirePermission(ctx, "expenses.expense.deleteOwn");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    if (!(await lockExpense(tx, input.expenseId))) throw new NotFoundError("Gasto no encontrado");
    const row = await findExpense(tx, input.expenseId);
    if (!row) throw new NotFoundError("Gasto no encontrado");
    if (row.createdByMemberId !== ctx.member.id) requirePermission(ctx, "expenses.expense.delete");

    // Los servicios de adjuntos usan `ctx.db`: con la transacción dentro, el desenlace es
    // atómico con el borrado.
    const inTx: HouseholdContext = { ...ctx, db: tx };
    for (const attachment of await listFor(inTx, expenseRef(row.id))) await unlink(inTx, attachment.id, expenseRef(row.id));
    // Partes, vínculos de etiquetas, asiento y entradas caen en cascada con el gasto.
    await tx.deleteFrom("expenses_expense").where("id", "=", row.id).execute();
    await emit(ctx, "expenses.expense.deleted", { expenseId: row.id, amountCents: row.amountCents }, { tx, ref: expenseRef(row.id), summaryParams: { description: row.description } });
    return { id: row.id };
  });
}

// `link` se usará al guardar el ticket de un gasto (apartado 3.3); se reexporta para que el
// resto del módulo enlace adjuntos por el mismo sitio que los desenlaza.
export { link as linkExpenseAttachment };
