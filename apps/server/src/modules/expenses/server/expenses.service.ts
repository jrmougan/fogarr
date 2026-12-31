import { ConflictError, entityRefKey, isDomainError, NotFoundError, PolicyError, roleAtLeast, type EntityRef } from "@fogarr/core/kernel";
import { formatMoney } from "@fogarr/core/lib/money";
import { isPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import { DEFAULT_CATEGORY_KEY, searchText } from "@fogarr/module-expenses/domain/categories";
import { guardiansForEdit } from "@fogarr/module-expenses/domain/guardians";
import { latestExpenseDate } from "@fogarr/module-expenses/domain/policy";
import { applyPurchase, samePurchase, sameTicket } from "@fogarr/module-expenses/domain/purchase";
import {
  assertAssigneesParticipate,
  computeExpenseSplit,
  formatQuantity,
  parseQuantity,
  recalculateExpenseSplit,
  validateReceiptLines,
  type ExpenseSplitInput,
  type ReceiptLine,
} from "@fogarr/module-expenses/domain/receipt";
import { defaultSplit, MAX_AMOUNT_CENTS, type SplitPart } from "@fogarr/module-expenses/domain/splits";
import type { Expense, ExpenseAllocation, ExpenseCreateInput, ExpenseListInput, ExpenseListOutput, ExpenseOrigin, ExpenseUpdateInput, ReceiptInput, ReceiptLineOutput, ReceiptSetInput } from "@fogarr/module-expenses/domain/types";
import { getAttachment, link, listFor, unlink } from "@/core/attachments";
import { allocationsOf, syncFromProvider } from "@/core/costs";
import { instantFromDb, toPage, type TenantDb } from "@/core/db";
import { countDocumentsOf, removeDocumentsFor } from "@/core/documents";
import { resolveEntities } from "@/core/entities";
import { emit, type ActivityChanges } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelPendingDelivery, notify } from "@/core/notifications";
import { loadEffectiveCategories } from "./categories.service";
import { creationFingerprint } from "./creation-fingerprint";
import { ExpenseInputError, fromDomain, goneCategory, isUniqueViolation, requireActiveHousehold } from "./errors";
import { findExpense, findExpenses, findReceiptLines, findTicketCandidates, insertShares, originOf, purchaseColumns, purchaseOf, replaceShares, sharesOf, summarizeExpenses, writeTags, type ExpenseFilters, type ExpenseRow, type ExpenseShares, type ReceiptLineRow } from "./expenses.repo";
import { assumedDebts, rebalanceGuardians } from "./guardians.service";
import { noticeDescription } from "./notice-description";
import { publishExpenseLedger } from "./ledger";
import { lockActiveMembers, lockExpenseAndOrigin } from "./locks";
import { alreadyRecurring, createSeriesFromExpense, endSeriesIn, recurrenceOf, validRecurrence } from "./recurring.service";
import { loadGuardians, loadMembers, loadProfiles, type HouseholdMember } from "./members";
import { readSettings } from "./settings.service";
import { alreadyShared } from "./shared-trail";
import { settlementsForTimeline } from "./settlements.service";
import { closeReview, pendingReviewFor, requestBackgroundScan } from "./receipt-scan-requests.service";

// Servicios de gastos (docs/spec/02-gastos.md, apartados 3.1 y 3.2): funciones públicas
// `(ctx, input) → resultado` que devuelven los tipos de salida del contrato, nunca filas de
// la base de datos. No conocen `Request`, cookies ni cabeceras. Toda escritura empieza por
// `requirePermission(ctx, …)` y ocurre en UNA transacción: gasto, partes, etiquetas, ticket
// (enlace de la imagen y desglose), asiento del libro mayor y evento.

const DESCRIPTION_MAX = 200;
const NOTES_MAX = 2000;

export const expenseRef = (expenseId: string): EntityRef => ({ moduleId: "expenses", entityType: "expense", entityId: expenseId });

/** Resumen del reparto ya traducido (apartado 5: texto compuesto por el servidor). */
export function splitSummary(row: ExpenseRow, members: ReadonlyMap<string, HouseholdMember>, t: Translate): string {
  const count = row.splits.length;
  const name = count === 1 ? (members.get(row.splits[0]?.memberId ?? "")?.displayName ?? "") : "";
  const key = `expenses.split.summary.${row.splitStrategy}`;
  const text = t(key, { count, name });
  return text === key ? t("expenses.split.summary.unknown", { count, name }) : text;
}

const ORIGIN_BATCH = 100;

/**
 * Procedencia de unos gastos («Viene de: …», RF-GAS-57), por `entityRefKey`. Título, icono y
 * ruta los da el núcleo con el resolutor del módulo de origen: Gastos no sabe qué es un
 * repostaje. Lo que no se puede resolver (módulo inactivo o sin acceso, entidad borrada) se
 * queda en la referencia desnuda. Sin gastos con origen no se consulta nada.
 */
async function loadOrigins(ctx: HouseholdContext, rows: readonly ExpenseRow[]): Promise<Map<string, ExpenseOrigin>> {
  const refs = rows.flatMap((row) => originOf(row) ?? []);
  const origins = new Map<string, ExpenseOrigin>(refs.map((ref) => [entityRefKey(ref), { ...ref }]));
  if (refs.length === 0 || !ctx.can("core.household.read")) return origins;
  for (let start = 0; start < refs.length; start += ORIGIN_BATCH) {
    const { items } = await resolveEntities(ctx, { refs: refs.slice(start, start + ORIGIN_BATCH) });
    for (const { ref, title, subtitle, icon, href } of items) {
      origins.set(`${ref.moduleId}:${ref.entityType}:${ref.entityId}`, { ...ref, title, icon, href, ...(subtitle === undefined ? {} : { subtitle }) });
    }
  }
  return origins;
}

/**
 * A qué está imputado cada gasto (RF-NUC-174), por id de gasto. De una entidad que el miembro no ve
 * solo sale el módulo: ni título ni identificador.
 */
async function loadAllocations(ctx: HouseholdContext, rows: readonly ExpenseRow[]): Promise<Map<string, ExpenseAllocation>> {
  const subjects = await allocationsOf(ctx.db, rows.map((row) => row.id));
  if (subjects.size === 0) return new Map();
  const items = ctx.can("core.household.read") ? (await resolveEntities(ctx, { refs: [...subjects.values()] })).items : [];
  const seen = new Map(items.map(({ ref, title, subtitle, icon, href }) => [entityRefKey(ref as EntityRef), { ...ref, title, icon, href, ...(subtitle === undefined ? {} : { subtitle }) }]));
  return new Map([...subjects].map(([id, subject]) => [id, seen.get(entityRefKey(subject)) ?? { moduleId: subject.moduleId }]));
}

function toExpense(row: ExpenseRow, members: readonly HouseholdMember[], t: Translate, origins: ReadonlyMap<string, ExpenseOrigin>, allocations: ReadonlyMap<string, ExpenseAllocation>): Expense {
  const origin = originOf(row);
  const byId = new Map(members.map((member) => [member.id, member]));
  const position = new Map(members.map((member, index) => [member.id, index]));
  // Quién responde de una parte, si no es su titular (RF-GAS-19): los tutores que tenía en ESTE gasto.
  const chargedTo = (memberId: string) =>
    row.charges
      .filter((charge) => charge.dependentMemberId === memberId)
      .sort((a, b) => (position.get(a.guardianMemberId) ?? 0) - (position.get(b.guardianMemberId) ?? 0))
      .map((charge) => ({ memberId: charge.guardianMemberId, amountCents: charge.amountCents }));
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
      .map((split) => {
        const charged = chargedTo(split.memberId);
        return { memberId: split.memberId, amountCents: split.amountCents, inputValue: split.inputValue, ...(charged.length > 0 ? { chargedTo: charged } : {}) };
      }),
    splitSummary: splitSummary(row, byId, t),
    notes: row.notes,
    tags: row.tags.map((tag) => ({ id: tag.id, name: tag.name, color: tag.color })),
    receiptAttachmentId: row.receiptAttachmentId,
    receiptLineCount: Number(row.receiptLineCount ?? 0),
    seriesId: row.seriesId,
    occurrenceDate: row.occurrenceDate,
    origin: origin === null ? null : (origins.get(entityRefKey(origin)) ?? { ...origin }),
    allocation: allocations.get(row.id) ?? null,
    purchase: purchaseOf(row),
    createdAt: instantFromDb(row.createdAt),
    updatedAt: instantFromDb(row.updatedAt),
  };
}

/** `NUMERIC(10,3)` llega como texto («1.000»): se devuelve en su forma canónica («1»). */
function toReceiptLine(row: ReceiptLineRow, position: ReadonlyMap<string, number>): ReceiptLineOutput {
  return {
    id: row.id,
    position: row.position,
    description: row.description,
    quantity: formatQuantity(parseQuantity(String(row.quantity)) ?? 1000),
    unitPriceCents: row.unitPriceCents,
    totalCents: row.totalCents,
    assigneeMemberIds: row.assignees.map((assignee) => assignee.memberId).sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0)),
  };
}

async function loadReceiptLines(db: TenantDb, expenseId: string, members: readonly HouseholdMember[]): Promise<ReceiptLineOutput[]> {
  const position = new Map(members.map((member, index) => [member.id, index]));
  return (await findReceiptLines(db, expenseId)).map((row) => toReceiptLine(row, position));
}

/**
 * ¿Hay una liquidación CONFIRMED que ya contaba con este gasto? (RF-GAS-04 CA6, RF-GAS-05
 * CA5). Afectados: quien pagó y quien responde de una parte (los tutores, si se les cargó o la asumieron después).
 * Basta una confirmada en la que uno de ellos pague o cobre y que sea posterior al gasto, por alta (se confirmó después de registrarlo) o
 * por fecha (su fecha es posterior a la del gasto). Solo avisa: editar o borrar sigue
 * permitido y el saldo se corrige solo. Criterio PENDIENTE DE CONFIRMAR
 * (docs/cambios/2026-12-10-gastos-editar-tras-liquidar.md).
 */
async function coveredBySettlement(db: TenantDb, row: ExpenseRow): Promise<boolean> {
  const dependents = new Set(row.charges.map((charge) => charge.dependentMemberId));
  const liable = row.splits.map((split) => split.memberId).filter((memberId) => !dependents.has(memberId));
  const assumed = liable.length === 0 ? [] : await assumedDebts(db, liable);
  const affected = [...new Set([row.paidByMemberId, ...liable, ...row.charges.map((charge) => charge.guardianMemberId), ...assumed.map((debt) => debt.guardianMemberId)])];
  const found = await db
    .selectFrom("expenses_settlement")
    .select("id")
    .where("status", "=", "CONFIRMED")
    .where((eb) => eb.or([eb("fromMemberId", "in", affected), eb("toMemberId", "in", affected)]))
    .where((eb) => eb.or([eb("resolvedAt", ">", row.createdAt), eb("date", ">", row.date)]))
    .limit(1)
    .executeTakeFirst();
  return found !== undefined;
}

/**
 * El detalle añade al gasto su desglose y, SOLO para administradores, con qué proveedor y
 * modelo se leyó el ticket (RF-GAS-30 CA1). Nunca la respuesta original del modelo.
 */
async function toExpenseDetail(ctx: HouseholdContext, db: TenantDb, row: ExpenseRow, members: readonly HouseholdMember[], t: Translate): Promise<Expense> {
  // Con `db`: dentro de una escritura, el resolutor debe usar su misma transacción.
  const inDb = { ...ctx, db };
  const expense = toExpense(row, members, t, await loadOrigins(inDb, [row]), await loadAllocations(inDb, [row]));
  expense.receiptLines = await loadReceiptLines(db, row.id, members);
  if (roleAtLeast(ctx.member.role, "ADMIN")) {
    const scan = await db.selectFrom("expenses_receipt_scan").select(["id", "status", "provider", "model"]).where("expenseId", "=", row.id).orderBy("createdAt", "desc").limit(1).executeTakeFirst();
    expense.receiptScan = scan ?? null;
  }
  // La serie de la que es ocurrencia, resumida, para quien puede ver las series.
  if (ctx.can("expenses.recurring.read")) expense.recurrence = await recurrenceOf(db, row.seriesId);
  // La lectura hecha en segundo plano que quien la pidió aún no ha revisado (RF-GAS-75 CA2).
  expense.pendingReceiptReview = await pendingReviewFor(ctx, db, row);
  // ¿Editarlo o borrarlo movería un saldo ya liquidado? (RF-GAS-04 CA6, RF-GAS-05 CA5).
  if (ctx.can("expenses.settlement.read")) expense.affectsSettledBalance = await coveredBySettlement(db, row);
  // Se borran con él: quien vaya a borrarlo debe saber cuántos (RF-GAS-05 CA7).
  expense.documentCount = (await countDocumentsOf(db, expenseRef(row.id), [row.id])).get(row.id) ?? 0;
  expense.possibleDuplicateId = await possibleDuplicateOf(db, row);
  return expense;
}

/** El gasto más antiguo que parece el mismo ticket (RF-GAS-01 CA9), o `null`. Solo avisa: puede ser legítimo. */
async function possibleDuplicateOf(db: TenantDb, row: ExpenseRow): Promise<string | null> {
  if (row.merchantTaxId === null || row.receiptNumber === null) return null;
  return (await findTicketCandidates(db, row)).find((candidate) => sameTicket(candidate, row))?.id ?? null;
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
    hasReceipt: input.hasReceipt === undefined ? undefined : input.hasReceipt === "true",
    originModule: input.originModule,
  };
  const [rows, summary, members] = await Promise.all([findExpenses(ctx.db, filters, input), summarizeExpenses(ctx.db, filters), loadMembers(ctx.db)]);
  const pageRows = toPage(rows, input, (row) => row);
  const origins = await loadOrigins(ctx, pageRows.items);
  const allocations = await loadAllocations(ctx, pageRows.items);
  const page = { items: pageRows.items.map((row) => toExpense(row, members, t, origins, allocations)), nextCursor: pageRows.nextCursor };
  const output: ExpenseListOutput = { ...page, summary: { count: summary.count, totalCents: summary.totalCents } };
  if (input.include === "settlements") output.settlements = await timelineSettlements(ctx, filters, input.cursor, page);
  return output;
}

/**
 * Pagos de la cronología que corresponden a ESTA página (RF-GAS-07): los de fecha posterior
 * a la del último gasto de la página (si hay más páginas) y no posterior a la del último
 * gasto de la página anterior (el cursor). Así cada pago sale en una sola página y el
 * cliente lo intercala por fecha. Al filtrar por texto, categoría, etiqueta o módulo de origen no aparecen
 * (CA2); el filtro de pagador los limita a los que pagó ese miembro. El resumen cuenta solo
 * gastos (CA3). Quien no puede ver liquidaciones recibe la lista vacía.
 */
async function timelineSettlements(ctx: HouseholdContext, filters: ExpenseFilters, cursor: string | undefined, page: { items: Expense[]; nextCursor: string | null }) {
  if (!ctx.can("expenses.settlement.read")) return [];
  if (filters.q?.trim() || filters.categoryIds?.length || filters.tagIds?.length || filters.originModule) return [];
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
  return toExpenseDetail(ctx, ctx.db, row, members, t);
}

/**
 * Desglose del ticket de un gasto (RF-GAS-33): líneas en céntimos, por posición, con sus
 * asignados. Vale con lectura, también en hogares archivados. Sin desglose, lista vacía.
 */
export async function getReceiptLines(ctx: HouseholdContext, input: { expenseId: string }): Promise<{ items: ReceiptLineOutput[] }> {
  requirePermission(ctx, "expenses.expense.read");
  const exists = await ctx.db.selectFrom("expenses_expense").select("id").where("id", "=", input.expenseId).executeTakeFirst();
  if (!exists) throw new NotFoundError("Gasto no encontrado");
  return { items: await loadReceiptLines(ctx.db, input.expenseId, await loadMembers(ctx.db)) };
}

// ---------------------------------------------------------------------------------------
// Validación del contenido: cada causa, su código (RF-GAS-01 CA3)

export function validDescription(value: string): string {
  const description = value.trim();
  if (description.length < 1 || Array.from(description).length > DESCRIPTION_MAX) {
    throw new ExpenseInputError("INVALID_DESCRIPTION", "La descripción debe tener entre 1 y 200 caracteres");
  }
  return description;
}

export function validAmount(value: number): number {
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

export function validNotes(value: string | null | undefined): string | null {
  const notes = value?.trim() ?? "";
  if (Array.from(notes).length > NOTES_MAX) throw new ExpenseInputError("INVALID_NOTES", "Las notas no pueden pasar de 2000 caracteres");
  return notes.length > 0 ? notes : null;
}

/** La categoría debe estar en el conjunto efectivo del hogar: una desconocida nunca se convierte en `other`. */
export async function validCategory(tx: TenantDb, categoryId: string | undefined): Promise<string> {
  const categories = await loadEffectiveCategories(tx);
  const category = categoryId === undefined ? categories.find((candidate) => candidate.key === DEFAULT_CATEGORY_KEY) : categories.find((candidate) => candidate.id === categoryId);
  if (!category) throw new ExpenseInputError("INVALID_CATEGORY", "La categoría no existe en este hogar");
  return category.id;
}

/** Solo etiquetas del mismo hogar que el gasto (RF-GAS-47 CA2). */
export async function validTags(tx: TenantDb, tagIds: readonly string[]): Promise<string[]> {
  const unique = [...new Set(tagIds)];
  if (unique.length === 0) return [];
  const found = await tx.selectFrom("expenses_tag").select("id").where("id", "in", unique).execute();
  if (found.length !== unique.length) throw new ExpenseInputError("INVALID_TAG", "Una etiqueta no existe en este hogar");
  return unique;
}

export function validPayer(members: readonly HouseholdMember[], memberId: string): string {
  if (!members.some((member) => member.id === memberId && member.active)) throw new ExpenseInputError("INVALID_PAYER", "Quien paga debe ser un miembro activo del hogar");
  return memberId;
}

// ---------------------------------------------------------------------------------------
// Ticket: desglose, imagen y lectura de origen (apartado 3.3)

/** Sustituye el desglose entero (RF-GAS-25): las líneas no se editan una a una. `[]` lo elimina (CA3). */
async function writeReceiptLines(tx: TenantDb, expenseId: string, lines: readonly ReceiptLine[], now: Date): Promise<void> {
  // Los asignados caen en cascada con su línea.
  await tx.deleteFrom("expenses_receipt_line_item").where("expenseId", "=", expenseId).execute();
  if (lines.length === 0) return;
  const items = lines.map((line, position) => ({ id: createId(), line, position }));
  await tx
    .insertInto("expenses_receipt_line_item")
    .values(items.map(({ id, line, position }) => ({ id, expenseId, position, description: line.description, quantity: line.quantity, unitPriceCents: line.unitPriceCents, totalCents: line.totalCents, createdAt: now, updatedAt: now })))
    .execute();
  const assignees = items.flatMap(({ id, line }) => line.assigneeMemberIds.map((memberId) => ({ id: createId(), lineItemId: id, memberId, createdAt: now })));
  if (assignees.length > 0) await tx.insertInto("expenses_receipt_line_assignee").values(assignees).execute();
}

const storedLines = (rows: readonly ReceiptLineOutput[]): ReceiptLine[] =>
  rows.map((row) => ({ description: row.description, quantity: row.quantity, unitPriceCents: row.unitPriceCents, totalCents: row.totalCents, assigneeMemberIds: row.assigneeMemberIds }));

const linesKey = (lines: readonly ReceiptLine[]): string =>
  JSON.stringify(lines.map((line) => [line.description, line.quantity, line.unitPriceCents, line.totalCents, [...line.assigneeMemberIds].sort()]));

/**
 * La imagen del ticket: un adjunto de imagen de ESTE hogar que el miembro puede ver. Uno
 * ajeno, borrado o que no es una imagen da el mismo 422, sin distinguir (no se filtra si
 * existe en otro hogar).
 */
async function validReceiptAttachment(ctx: HouseholdContext, attachmentId: string): Promise<string> {
  try {
    const attachment = await getAttachment(ctx, attachmentId);
    if (attachment.mimeType === "image/webp") return attachment.id;
  } catch (error) {
    if (!isDomainError(error)) throw error;
  }
  throw new ExpenseInputError("RECEIPT_ATTACHMENT_INVALID", "La imagen del ticket no existe en este hogar");
}

/**
 * Anota en la lectura de origen qué gasto salió de ella (RF-GAS-30). Debe ser una lectura de
 * este hogar, propia (o de cualquiera, para un administrador), aún sin gasto o ya de este.
 */
async function attachScan(ctx: HouseholdContext, tx: TenantDb, scanId: string, expenseId: string): Promise<void> {
  const scan = await tx.selectFrom("expenses_receipt_scan").select(["id", "expenseId", "createdByMemberId"]).where("id", "=", scanId).executeTakeFirst();
  const mine = scan && (scan.createdByMemberId === ctx.member.id || roleAtLeast(ctx.member.role, "ADMIN"));
  if (!scan || !mine || (scan.expenseId !== null && scan.expenseId !== expenseId)) {
    throw new ExpenseInputError("RECEIPT_SCAN_INVALID", "La lectura del ticket no existe en este hogar");
  }
  // Guardar el gasto con una lectura hecha en segundo plano la da por revisada (RF-GAS-75 CA2).
  await closeReview(tx, scanId, ctx.now);
  if (scan.expenseId === expenseId) return;
  await tx.updateTable("expenses_receipt_scan").set({ expenseId, updatedAt: ctx.now }).where("id", "=", scanId).execute();
}

/** Líneas del cliente, validadas y normalizadas por el dominio (422 `RECEIPT_LINES_INVALID`). */
function validLines(receipt: ReceiptInput | undefined): ReceiptLine[] | null {
  if (receipt?.lines === undefined) return null;
  const lines = receipt.lines;
  return fromDomain(() => validateReceiptLines(lines));
}

export async function reloadExpense(ctx: HouseholdContext, tx: TenantDb, expenseId: string, members: readonly HouseholdMember[], t: Translate): Promise<Expense> {
  const row = await findExpense(tx, expenseId);
  if (!row) throw new Error("El gasto recién escrito no aparece");
  return toExpenseDetail(ctx, tx, row, members, t);
}

/**
 * ¿Es la misma alta que ya se guardó? Solo para los gastos creados SIN huella
 * (`clientInputHash` nulo: anteriores a ella); los demás se comparan con la huella de la
 * entrada original (`creationFingerprint`). Compara lo que la petición dice de forma
 * explícita con el estado ACTUAL del gasto; lo que dejó al valor por defecto (fecha,
 * categoría, pagador, reparto) no cuenta, porque el valor por defecto puede haber cambiado
 * entre el primer envío y el reenvío.
 */
function sameCreation(existing: Expense, input: ExpenseCreateInput): boolean {
  if (existing.description !== input.description.trim() || existing.amountCents !== input.amountCents) return false;
  if (input.date !== undefined && existing.date !== input.date) return false;
  if (input.categoryId !== undefined && existing.categoryId !== input.categoryId) return false;
  if (input.paidByMemberId !== undefined && existing.paidByMemberId !== input.paidByMemberId) return false;
  if (input.notes !== undefined && existing.notes !== (input.notes?.trim() || null)) return false;
  if (input.purchase !== undefined && !samePurchase(existing.purchase ?? null, fromDomain(() => applyPurchase(null, input.purchase)))) return false;
  if (input.tagIds !== undefined) {
    const tags = new Set(existing.tags.map((tag) => tag.id));
    if (tags.size !== new Set(input.tagIds).size || input.tagIds.some((id) => !tags.has(id))) return false;
  }
  if (input.split !== undefined) {
    if (existing.splitStrategy !== input.split.strategy) return false;
    const participants = new Set(existing.splits.map((split) => split.memberId));
    if (participants.size !== input.split.participants.length || input.split.participants.some((participant) => !participants.has(participant.memberId))) return false;
  }
  if (input.receipt?.attachmentId !== undefined && (existing.receiptAttachmentId ?? null) !== input.receipt.attachmentId) return false;
  if (input.receipt?.lines !== undefined) {
    const stored = existing.receiptLines ?? [];
    if (stored.length !== input.receipt.lines.length || stored.some((line, index) => line.totalCents !== input.receipt?.lines?.[index]?.totalCents)) return false;
  }
  return true;
}

/**
 * Lo que solo puede pedir `CostProvider` (RF-GAS-57), nunca una petición: de qué entidad de
 * otro módulo nace el gasto y los adjuntos de esa entidad, de cualquier tipo admitido, que se
 * enlazan también a él.
 */
export interface ExpenseProvenance {
  origin: EntityRef;
  attachmentIds: readonly string[];
}

/** Lo que solo puede pedir «pasar a compartido» (RF-GAS-08): la fecha ya se validó en el hogar de origen, cuya zona puede ir por delante. */
export interface ExpenseCreateOptions {
  keepDate?: boolean;
}

/**
 * Registra un gasto (RF-GAS-01): con solo descripción e importe vale, y el resto sale de los
 * valores por defecto (hoy en la zona del hogar, categoría `other`, paga quien registra,
 * reparto predeterminado del hogar). Gasto, partes, etiquetas, asiento y evento van en una
 * sola transacción; si las partes no suman el importe, se revierte todo. Con `recurrence`
 * nace además, en la misma transacción, la serie de la que este gasto es la primera
 * ocurrencia (RF-GAS-51): sin `split`, sus ocurrencias se repartirán entre los participantes
 * por defecto vigentes en cada fecha. La transacción congela la pertenencia al hogar
 * (`lockActiveMembers`): una baja simultánea espera, y el gasto nunca queda a nombre de alguien
 * que salió a la vez.
 */
const CREATED_NOTICE = "expenses.expense.created";

/** «{nombre} ha apuntado…» a quien paga o tiene parte en el gasto, propia o como tutor, salvo a quien lo apunta (RF-GAS-60 CA5). */
async function notifyCreated(ctx: HouseholdContext, tx: TenantDb, expense: { id: string; description: string; amountCents: number; paidByMemberId: string; shares: ExpenseShares }): Promise<void> {
  const { parts, charges } = expense.shares;
  const affected = new Set([expense.paidByMemberId, ...parts.filter((part) => part.amountCents !== 0).map((part) => part.memberId), ...charges.filter((charge) => charge.amountCents !== 0).map((charge) => charge.guardianMemberId)]);
  affected.delete(ctx.member.id);
  await notify(
    ctx,
    {
      type: CREATED_NOTICE,
      recipients: [...affected],
      titleKey: "expenses.notifications.expenseCreated.title",
      bodyKey: "expenses.notifications.expenseCreated.body",
      params: { name: { member: ctx.member.id }, amount: formatMoney(expense.amountCents, ctx.household.currency, ctx.household.locale), description: noticeDescription(expense.description) },
      ref: expenseRef(expense.id),
      dedupeKey: `expenses.expense:${expense.id}:created`,
    },
    { tx },
  );
}

export async function createExpense(ctx: HouseholdContext, input: ExpenseCreateInput, t: Translate, provenance?: ExpenseProvenance, options: ExpenseCreateOptions = {}): Promise<Expense> {
  requirePermission(ctx, "expenses.expense.create");
  if (input.id !== undefined && !isClientId(input.id)) throw new ExpenseInputError("INVALID_ID", "El identificador de cliente no es un cuid2");
  const fingerprint = input.id === undefined ? null : creationFingerprint(input);

  /** El gasto que ya existe con ese `id` de cliente, si es la misma alta; si es otra cosa, 409. */
  const existingCreation = async (db: TenantDb): Promise<Expense | null> => {
    if (input.id === undefined) return null;
    const stored = await db.selectFrom("expenses_expense").select("clientInputHash").where("id", "=", input.id).executeTakeFirst();
    if (!stored) {
      // Se guardó y después se pasó a otro hogar (RF-GAS-08 CA4): crearlo otra vez lo duplicaría.
      const shared = await alreadyShared(db, input.id);
      if (shared) throw shared;
      return null;
    }
    const reused = () => new ConflictError("Ya existe un gasto con ese identificador y otro contenido", { reason: "expense-id-reused" });
    if (stored.clientInputHash !== null && stored.clientInputHash !== fingerprint) throw reused();
    const row = await findExpense(db, input.id);
    if (!row) return null;
    const existing = await toExpenseDetail(ctx, db, row, await loadMembers(db), t);
    if (stored.clientInputHash === null && !sameCreation(existing, input)) throw reused();
    return existing;
  };

  // Un reenvío del alta (la cola de la aplicación tras perder la respuesta) se reconoce ANTES
  // de mirar el estado del hogar: si el alta ya se guardó, devuelve el gasto aunque el hogar
  // haya pasado después a «Saldando cuentas» o se haya archivado (RF-GAS-01 CA6).
  const repeated = await existingCreation(ctx.db);
  if (repeated) return repeated;

  requireActiveHousehold(ctx);
  const description = validDescription(input.description);
  const amountCents = validAmount(input.amountCents);
  const date = input.date === undefined ? todayIn(ctx.household.timezone, ctx.now) : options.keepDate ? plainDate(input.date) : validDate(ctx, input.date);
  const notes = validNotes(input.notes);
  const purchase = fromDomain(() => applyPurchase(null, input.purchase));
  const lines = validLines(input.receipt) ?? [];
  const recurrence = input.recurrence === undefined ? null : validRecurrence(ctx, input.recurrence);
  const id = input.id ?? createId();

  try {
    return await ctx.db.transaction(async (tx) => {
      // Un reenvío simultáneo de la misma alta no lo detecta la comprobación de arriba: lo
      // resuelve la clave primaria (abajo, en el `catch`).
      await lockActiveMembers(tx);
      const members = await loadMembers(tx);
      const active = members.filter((member) => member.active).map((member) => member.id);
      const paidByMemberId = validPayer(members, input.paidByMemberId ?? ctx.member.id);
      const categoryId = await validCategory(tx, input.categoryId);
      const tagIds = await validTags(tx, input.tagIds ?? []);
      const parts = await fromDomainAsync(async () => {
        const split: ExpenseSplitInput = input.split ?? defaultSplit((await readSettings(ctx, tx)).defaultSplitStrategy, await loadProfiles(tx, members));
        // `ITEMIZED` reparte por las líneas (RF-GAS-26); con las demás, sus asignados deben
        // participar (RF-GAS-26 CA4): lo comprueba el mismo `computeExpenseSplit`.
        const computed = computeExpenseSplit(amountCents, split, active, lines);
        return { strategy: split.strategy, parts: computed };
      });
      const shares = sharesOf(parts.parts, await loadGuardians(tx, members));
      // Los servicios de adjuntos usan `ctx.db`: con la transacción dentro, el enlace es
      // atómico con el alta.
      const inTx: HouseholdContext = { ...ctx, db: tx };
      const receiptAttachmentId = input.receipt?.attachmentId ? await validReceiptAttachment(inTx, input.receipt.attachmentId) : null;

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
          ...purchaseColumns(purchase),
          receiptAttachmentId,
          clientInputHash: fingerprint,
          ...(provenance ? { originModule: provenance.origin.moduleId, originType: provenance.origin.entityType, originId: provenance.origin.entityId } : {}),
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })
        .execute()
        .catch(goneCategory);
      // Otra vez, tras insertar: si lo estaban pasando a otro hogar, la inserción ha esperado a que acabase.
      if (input.id !== undefined) {
        const shared = await alreadyShared(tx, id);
        if (shared) throw shared;
      }
      await insertShares(tx, [{ id, shares }], ctx.now);
      await writeTags(tx, id, tagIds, ctx.now);
      await writeReceiptLines(tx, id, lines, ctx.now);
      const attachmentIds = new Set([...(receiptAttachmentId ? [receiptAttachmentId] : []), ...(provenance?.attachmentIds ?? [])]);
      for (const attachmentId of attachmentIds) await link(inTx, attachmentId, expenseRef(id), "receipt");
      if (input.receipt?.scanId) await attachScan(ctx, tx, input.receipt.scanId, id);
      await publishExpenseLedger(tx, { id, amountCents, date, paidByMemberId, shares }, ctx.now);
      await emit(ctx, "expenses.expense.created", { expenseId: id, amountCents, paidByMemberId, ...(provenance ? { origin: provenance.origin } : {}) }, { tx, ref: expenseRef(id), summaryParams: { description } });
      await notifyCreated(ctx, tx, { id, description, amountCents, paidByMemberId, shares });
      if (recurrence) {
        await createSeriesFromExpense(
          ctx,
          tx,
          { expenseId: id, description, amountCents, date, categoryId, paidByMemberId, splitStrategy: parts.strategy, parts: parts.parts, notes, tagIds, allParticipants: input.split === undefined },
          recurrence,
        );
      }
      return reloadExpense(ctx, tx, id, members, t);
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

/** ¿Puede este miembro editar ESTE gasto? El propio, o cualquiera con el permiso general (apartado 7). */
export const canEditExpense = (ctx: HouseholdContext, row: Pick<ExpenseRow, "createdByMemberId">): boolean =>
  ctx.household.status === "ACTIVE" && ctx.can("expenses.expense.updateOwn") && (row.createdByMemberId === ctx.member.id || ctx.can("expenses.expense.update"));

/** Como `canEditExpense`, para borrarlo. */
export const canRemoveExpense = (ctx: HouseholdContext, row: Pick<ExpenseRow, "createdByMemberId">): boolean =>
  ctx.household.status === "ACTIVE" && ctx.can("expenses.expense.deleteOwn") && (row.createdByMemberId === ctx.member.id || ctx.can("expenses.expense.delete"));

/**
 * Edita un gasto (RF-GAS-04). El cliente envía la ESTRATEGIA de reparto, no solo importes.
 *  - Cambiar solo quien paga no toca las partes, pero vuelve a publicar el asiento (CA1).
 *  - Cambiar el importe sin enviar reparto reaplica la estrategia guardada (CA2, RF-GAS-17).
 *  - Cambiar la fecha actualiza `postedDate` del asiento sin alterar importes (RF-GAS-02 CA2).
 *  - `receipt.lines` sustituye el desglose entero; un gasto `ITEMIZED` se recalcula desde sus
 *    líneas cuando cambian ellas o el importe (RF-GAS-17). `receipt.attachmentId` enlaza la
 *    imagen nueva y desenlaza la anterior (RF-GAS-32 CA1); quitarla no toca las líneas (CA2).
 *  - Quien ya participaba conserva los tutores que tenía en este gasto, o ninguno; quien entra usa los
 *    de hoy (RF-GAS-19 CA3). Si las partes no cambian, tampoco lo cargado.
 *  - `recurrence: null` termina la serie del gasto (RF-GAS-51 CA8); una regla convierte en
 *    recurrente un gasto que no lo es, con él como primera ocurrencia y su reparto tal cual.
 * La fila se bloquea: dos ediciones simultáneas se aplican una detrás de otra y el asiento
 * corresponde siempre al estado final. Con `expectedUpdatedAt`, la segunda no pisa a la
 * primera: si el gasto cambió desde que el cliente lo cargó, 409 `EXPENSE_CONFLICT` (CA5).
 * Como en el alta, la pertenencia al hogar queda congelada hasta confirmar (`lockActiveMembers`).
 * Si el gasto procede de un coste de otro módulo, su nuevo importe, fecha o pagador llegan al
 * coste en la MISMA transacción (RF-GAS-57 CA2, RF-NUC-128): nunca divergen.
 */
export async function updateExpense(ctx: HouseholdContext, input: ExpenseUpdateInput & { expenseId: string }, t: Translate): Promise<Expense> {
  requirePermission(ctx, "expenses.expense.updateOwn");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    if (!(await lockExpenseAndOrigin(tx, input.expenseId))) throw new NotFoundError("Gasto no encontrado");
    const row = await findExpense(tx, input.expenseId);
    if (!row) throw new NotFoundError("Gasto no encontrado");
    // Un gasto registrado por otro miembro exige el permiso general (MEMBER o más).
    if (row.createdByMemberId !== ctx.member.id) requirePermission(ctx, "expenses.expense.update");
    if (input.expectedUpdatedAt !== undefined && new Date(input.expectedUpdatedAt).getTime() !== row.updatedAt.getTime()) {
      throw new PolicyError("EXPENSE_CONFLICT", "El gasto ha cambiado desde que se cargó", { updatedAt: instantFromDb(row.updatedAt) });
    }

    // Después del gasto (ya bloqueado) se congela la pertenencia al hogar: el pagador y los
    // participantes que se validen abajo siguen activos hasta confirmar la edición.
    await lockActiveMembers(tx);
    const members = await loadMembers(tx);
    const order = new Map(members.map((member, index) => [member.id, index]));
    const stored = [...row.splits].sort((a, b) => (order.get(a.memberId) ?? 0) - (order.get(b.memberId) ?? 0));

    const description = input.description === undefined ? row.description : validDescription(input.description);
    const amountCents = input.amountCents === undefined ? row.amountCents : validAmount(input.amountCents);
    const date = input.date === undefined || input.date === row.date ? row.date : validDate(ctx, input.date);
    const notes = input.notes === undefined ? row.notes : validNotes(input.notes);
    const storedPurchase = purchaseOf(row);
    const purchase = fromDomain(() => applyPurchase(storedPurchase, input.purchase));
    const categoryId = input.categoryId === undefined || input.categoryId === row.categoryId ? row.categoryId : await validCategory(tx, input.categoryId);
    const paidByMemberId = input.paidByMemberId === undefined || input.paidByMemberId === row.paidByMemberId ? row.paidByMemberId : validPayer(members, input.paidByMemberId);
    const tagIds = input.tagIds === undefined ? null : await validTags(tx, input.tagIds);

    const previousLines = storedLines(await loadReceiptLines(tx, row.id, members));
    const newLines = validLines(input.receipt);
    const lines = newLines ?? previousLines;
    const linesChanged = newLines !== null && linesKey(newLines) !== linesKey(previousLines);

    let splitStrategy: string = row.splitStrategy;
    let parts: SplitPart[] | null = null;
    if (input.split !== undefined) {
      const split = input.split;
      // Pueden participar los miembros activos y quienes ya tenían parte en este gasto
      // (aunque hayan salido): editar un gasto antiguo no obliga a rehacer su reparto.
      const allowed = members.filter((member) => member.active || stored.some((part) => part.memberId === member.id)).map((member) => member.id);
      parts = fromDomain(() => computeExpenseSplit(amountCents, split, allowed, lines));
      splitStrategy = split.strategy;
    } else if (amountCents !== row.amountCents || (linesChanged && row.splitStrategy === "ITEMIZED")) {
      const active = new Set(members.filter((member) => member.active).map((member) => member.id));
      parts = fromDomain(() => recalculateExpenseSplit(amountCents, row.splitStrategy, stored.map((part) => ({ ...part, active: active.has(part.memberId) })), lines));
    }
    if (newLines !== null || parts !== null) fromDomain(() => assertAssigneesParticipate(lines, (parts ?? stored).map((part) => part.memberId)));

    // Imagen del ticket: `undefined` no la toca, `null` la quita, otro identificador la sustituye.
    const inTx: HouseholdContext = { ...ctx, db: tx };
    const requestedAttachment = input.receipt?.attachmentId;
    const receiptAttachmentId =
      requestedAttachment === undefined || requestedAttachment === row.receiptAttachmentId ? row.receiptAttachmentId : requestedAttachment === null ? null : await validReceiptAttachment(inTx, requestedAttachment);
    const attachmentChanged = receiptAttachmentId !== row.receiptAttachmentId;
    const scanId = input.receipt?.scanId ?? null;

    // Recurrencia: `undefined` no la toca, `null` termina la serie, una regla crea una.
    const series = input.recurrence === undefined ? null : await recurrenceOf(tx, row.seriesId);
    const liveSeries = series !== null && series !== undefined && series.status !== "ENDED" ? series : null;
    let recurrenceAction: { end: string } | { create: ReturnType<typeof validRecurrence> } | null = null;
    if (input.recurrence === null) {
      if (liveSeries) recurrenceAction = { end: liveSeries.seriesId };
    } else if (input.recurrence !== undefined) {
      const rule = validRecurrence(ctx, input.recurrence);
      if (!liveSeries) recurrenceAction = { create: rule };
      else if (liveSeries.unit !== rule.unit || liveSeries.every !== rule.every) throw alreadyRecurring();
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
    // Del ticket solo se anota QUE cambió: ni líneas ni importes de producto van a la actividad.
    track("hasReceiptImage", row.receiptAttachmentId !== null, receiptAttachmentId !== null);
    if (linesChanged) changes["receiptLineCount"] = { from: previousLines.length, to: lines.length };
    const splitsChanged = parts !== null && JSON.stringify(parts.map((part) => [part.memberId, part.amountCents, part.inputValue])) !== JSON.stringify(stored.map((part) => [part.memberId, part.amountCents, part.inputValue]));
    const storedShares: ExpenseShares = { parts: stored, charges: row.charges };
    const shares =
      parts !== null && splitsChanged ? sharesOf(parts, guardiansForEdit(storedShares, await loadGuardians(tx, members), members.map((member) => member.id))) : storedShares;
    const tagsChanged = tagIds !== null && JSON.stringify([...tagIds].sort()) !== JSON.stringify(row.tags.map((tag) => tag.id).sort());
    const contentChanged = Object.keys(changes).length > 0 || splitsChanged || tagsChanged || attachmentChanged || scanId !== null || notes !== row.notes || !samePurchase(purchase, storedPurchase);
    if (!contentChanged && recurrenceAction === null) return toExpenseDetail(ctx, tx, row, members, t);

    if (contentChanged) {
      await tx
        .updateTable("expenses_expense")
        .set({ description, descriptionSearch: searchText(description), amountCents, date, categoryId, paidByMemberId, splitStrategy: splitStrategy as typeof row.splitStrategy, notes, ...purchaseColumns(purchase), receiptAttachmentId, updatedAt: ctx.now })
        .where("id", "=", row.id)
        .execute()
        .catch(goneCategory);
      if (splitsChanged) await replaceShares(tx, row.id, shares, ctx.now);
      if (tagIds !== null && tagsChanged) await writeTags(tx, row.id, tagIds, ctx.now);
      if (linesChanged) await writeReceiptLines(tx, row.id, lines, ctx.now);
      if (attachmentChanged) {
        if (row.receiptAttachmentId) await unlink(inTx, row.receiptAttachmentId, expenseRef(row.id));
        if (receiptAttachmentId) await link(inTx, receiptAttachmentId, expenseRef(row.id), "receipt");
      }
      if (scanId) await attachScan(ctx, tx, scanId, row.id);
      await publishExpenseLedger(tx, { id: row.id, amountCents, date, paidByMemberId, shares }, ctx.now);
      // El coste, antes que lo asumido por los tutores: quien borra su entidad ya lo tiene cuando pide lo segundo.
      const origin = originOf(row);
      const shared = amountCents !== row.amountCents || date !== row.date || paidByMemberId !== row.paidByMemberId;
      if (origin && shared) await syncFromProvider(inTx, row.id, origin, { amountCents, date, paidByMemberId });
      // Sin procedencia, el coste que puede haber es el de haberlo imputado (RF-NUC-174).
      if (!origin && (shared || description !== row.description)) await syncFromProvider(inTx, row.id, expenseRef(row.id), { amountCents, date, paidByMemberId, description });
      // Rastro del saldo (RF-GAS-34 CA6): lo que el gasto aportaba y aporta a cada miembro cuyo saldo cambia,
      // también cuando cambian las partes sin cambiar la estrategia, y lo que pasa a sus tutores. Ids y céntimos.
      const balanceChange = await rebalanceGuardians(tx, row.id, { amountCents: row.amountCents, paidByMemberId: row.paidByMemberId, shares: storedShares }, { amountCents, paidByMemberId, shares }, ctx.now);
      if (balanceChange) changes["balanceByMember"] = balanceChange;
      await emit(ctx, "expenses.expense.updated", { expenseId: row.id }, { tx, ref: expenseRef(row.id), summaryParams: { description }, changes });
    }
    // La serie cambia aparte del gasto: terminarla no toca sus ocurrencias (ni esta).
    if (recurrenceAction && "end" in recurrenceAction) await endSeriesIn(ctx, tx, recurrenceAction.end);
    if (recurrenceAction && "create" in recurrenceAction) {
      await createSeriesFromExpense(
        ctx,
        tx,
        { expenseId: row.id, description, amountCents, date, categoryId, paidByMemberId, splitStrategy, parts: parts ?? stored, notes, tagIds: tagIds ?? row.tags.map((tag) => tag.id), allParticipants: false },
        recurrenceAction.create,
      );
    }
    return reloadExpense(ctx, tx, row.id, members, t);
  });
}

/**
 * Pone o sustituye la imagen del ticket de un gasto ya creado (`setReceipt`, RF-GAS-75 CA2): lo
 * que hace la cola de la aplicación tras subir la foto de un gasto que se apuntó sin conexión.
 * Compara y sustituye: si el ticket ya es ese adjunto, devuelve el gasto sin tocar nada (la
 * cola puede repetirla); si no es el que el cliente esperaba (`replacesAttachmentId`), 409
 * `RECEIPT_CONFLICT` en lugar de pisar el que puso otra persona. Mismos permisos y estados que
 * editar; el importe, el reparto y el desglose no cambian.
 */
export async function setExpenseReceipt(ctx: HouseholdContext, input: ReceiptSetInput & { expenseId: string }, t: Translate): Promise<Expense> {
  requirePermission(ctx, "expenses.expense.updateOwn");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    if (!(await lockExpenseAndOrigin(tx, input.expenseId))) throw new NotFoundError("Gasto no encontrado");
    const row = await findExpense(tx, input.expenseId);
    if (!row) throw new NotFoundError("Gasto no encontrado");
    if (row.createdByMemberId !== ctx.member.id) requirePermission(ctx, "expenses.expense.update");
    const members = await loadMembers(tx);
    if (row.receiptAttachmentId === input.attachmentId) return toExpenseDetail(ctx, tx, row, members, t);
    if ((row.receiptAttachmentId ?? null) !== input.replacesAttachmentId) {
      throw new PolicyError("RECEIPT_CONFLICT", "El gasto ya tiene otra imagen de ticket", { receiptAttachmentId: row.receiptAttachmentId });
    }
    const inTx: HouseholdContext = { ...ctx, db: tx };
    const attachmentId = await validReceiptAttachment(inTx, input.attachmentId);
    await tx.updateTable("expenses_expense").set({ receiptAttachmentId: attachmentId, updatedAt: ctx.now }).where("id", "=", row.id).execute();
    if (row.receiptAttachmentId) await unlink(inTx, row.receiptAttachmentId, expenseRef(row.id));
    await link(inTx, attachmentId, expenseRef(row.id), "receipt");
    // Foto hecha sin conexión y sin leer: se lee en segundo plano y se avisa (RF-GAS-75 CA2).
    if (input.scanInBackground === true) await requestBackgroundScan(ctx, tx, row.id, attachmentId);
    const changes: ActivityChanges = row.receiptAttachmentId === null ? { hasReceiptImage: { from: false, to: true } } : {};
    await emit(ctx, "expenses.expense.updated", { expenseId: row.id }, { tx, ref: expenseRef(row.id), summaryParams: { description: row.description }, changes });
    return reloadExpense(ctx, tx, row.id, members, t);
  });
}

/**
 * Elimina un gasto con sus partes, sus vínculos de etiquetas, su desglose y su asiento (RF-GAS-05): el
 * saldo se corrige solo. Sus adjuntos quedan sin enlace y los recoge la purga del núcleo.
 * Borrar una ocurrencia de una serie no toca la serie (CA3): su fecha ya está reclamada y no
 * se vuelve a crear. Un gasto importado de un CSV deja su huella en una lápida `DELETED`
 * (CA6): reimportar el mismo extracto no lo vuelve a crear salvo que se pida de forma explícita.
 * En la misma transacción, el coste de otro módulo del que procediera queda `DETACHED` (CA4) y el
 * de haberlo imputado se borra (RF-NUC-174). Sus documentos del archivador se van con él (CA7),
 * también cuando lo borra otro módulo con su registro.
 */
export async function removeExpense(ctx: HouseholdContext, input: { expenseId: string }): Promise<{ id: string }> {
  requirePermission(ctx, "expenses.expense.deleteOwn");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    const locked = await lockExpenseAndOrigin(tx, input.expenseId);
    if (!locked) throw new NotFoundError("Gasto no encontrado");
    const row = await findExpense(tx, input.expenseId);
    if (!row) throw new NotFoundError("Gasto no encontrado");
    if (row.createdByMemberId !== ctx.member.id) requirePermission(ctx, "expenses.expense.delete");

    await eraseExpense(ctx, tx, row, locked.importFingerprint);
    // Rastro del saldo (RF-GAS-34 CA6): lo que el gasto aportaba a cada miembro pasa a 0, con lo que se
    // devuelve a los tutores que ya habían asumido una parte (RF-GAS-19 CA4).
    const balanceChange = await rebalanceGuardians(tx, row.id, { amountCents: row.amountCents, paidByMemberId: row.paidByMemberId, shares: { parts: row.splits, charges: row.charges } }, null, ctx.now);
    const origin = originOf(row);
    await emit(
      ctx,
      "expenses.expense.deleted",
      { expenseId: row.id, amountCents: row.amountCents, ...(origin ? { origin } : {}) },
      { tx, ref: expenseRef(row.id), summaryParams: { description: row.description }, ...(balanceChange ? { changes: { balanceByMember: balanceChange } } : {}) },
    );
    // Lo último: toma las series de recordatorios, y van siempre después del coste.
    await removeDocumentsFor({ ...ctx, db: tx }, expenseRef(row.id));
    return { id: row.id };
  });
}

/**
 * Lo común a borrar un gasto (RF-GAS-05) y a pasarlo a otro hogar (RF-GAS-08), con la fila ya bloqueada
 * (`lockExpenseAndOrigin`): enlaces de sus adjuntos, la fila con lo que cae en cascada, la lápida de su huella y
 * su coste. El evento y los documentos del archivador son de quien llama.
 */
export async function eraseExpense(ctx: HouseholdContext, tx: TenantDb, row: ExpenseRow, importFingerprint: string | null, moved?: { movedExpenseId: string }): Promise<void> {
  // Los servicios de adjuntos usan `ctx.db`: con la transacción dentro, el desenlace es
  // atómico con el borrado.
  const inTx: HouseholdContext = { ...ctx, db: tx };
  for (const attachment of await listFor(inTx, expenseRef(row.id))) await unlink(inTx, attachment.id, expenseRef(row.id));
  await cancelPendingDelivery(tx, { types: [CREATED_NOTICE], ref: expenseRef(row.id) });
  // Partes, cargos, vínculos de etiquetas, desglose, asiento y entradas caen en cascada con el
  // gasto; la lectura de OCR de la que salió se conserva, ya sin gasto.
  await tx.deleteFrom("expenses_expense").where("id", "=", row.id).execute();
  // Lápida del gasto importado (RF-GAS-05 CA6, RF-GAS-08 CA7, RF-GAS-53 CA2), en la misma
  // transacción. No debería haber ya una con esa huella (la importación no crea un gasto con una
  // huella con lápida sin quitarla antes); si la hay, `MOVED` manda: no admite `includeDeleted`.
  if (importFingerprint) {
    const reason = moved ? ("MOVED" as const) : ("DELETED" as const);
    const values = { movedExpenseId: moved?.movedExpenseId ?? null, reason, updatedAt: ctx.now };
    await tx
      .insertInto("expenses_import_tombstone")
      .values({ id: createId(), importFingerprint, createdAt: ctx.now, ...values })
      .onConflict((conflict) => {
        const target = conflict.columns(["householdId", "importFingerprint"]);
        return moved ? target.doUpdateSet(values) : target.doNothing();
      })
      .execute();
  }
  await syncFromProvider(inTx, row.id, originOf(row) ?? expenseRef(row.id), { deleted: true });
}
