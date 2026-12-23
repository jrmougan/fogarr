import { NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { normalizeTagName } from "@fogarr/module-expenses/domain/categories";
import { recalculateExpenseSplit } from "@fogarr/module-expenses/domain/receipt";
import { nextOccurrenceAfter } from "@fogarr/module-expenses/domain/recurring";
import type { Expense, ExpenseShareInput, ExpenseShareOutput } from "@fogarr/module-expenses/domain/types";
import { copyToHousehold, discardUnsavedCopy, goneAttachments } from "@/core/attachments";
import { instantFromDb } from "@/core/db";
import { countDocumentsOf } from "@/core/documents";
import { emit } from "@/core/events";
import { inBothHouseholds, loadOwnHousehold } from "@/core/households";
import type { Translate } from "@/core/i18n";
import { logger, type HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { lockSeries } from "@/core/reminders";
import { loadEffectiveCategories } from "./categories.service";
import { ExpenseInputError, fromDomain, requireActiveHousehold } from "./errors";
import { findExpense, type ExpenseRow } from "./expenses.repo";
import { createExpense, eraseExpense, expenseRef, getReceiptLines, reloadExpense } from "./expenses.service";
import { lockExpenseAndOrigin } from "./locks";
import { loadMembers } from "./members";
import { endSeriesIn, insertSeries, validRecurrence } from "./recurring.service";

// Pasar un gasto del hogar personal a uno compartido (docs/spec/02-gastos.md, RF-GAS-08): se da de alta
// otro en el destino y se borra el de origen, en UNA transacción sobre los dos hogares.
//
// Orden de bloqueo: todo lo que identifica al gasto en el ORIGEN (clave de su coste → gasto → serie) →
// DESTINO (cuota de adjuntos → hogar y miembros → alta) → lo que cuelga del gasto en el ORIGEN (coste →
// series de recordatorios). El origen es siempre un hogar personal y el destino nunca lo es, así que dos
// operaciones no pueden tomar los mismos dos hogares en orden contrario.
//
// Los demás miembros del destino no ven nada más del hogar personal: ni de dónde viene el gasto, ni su
// historial, ni la lectura del ticket, ni sus otras fotos, ni el nombre de una categoría propia.

const targetInvalid = (reason: string) => new ExpenseInputError("SHARE_TARGET_INVALID", "A ese hogar no se puede pasar este gasto", { reason });

function assertTarget(source: HouseholdContext, target: HouseholdContext): void {
  if (target.household.type === "PERSONAL") throw targetInvalid("PERSONAL");
  if (target.member.role === "GUEST") throw targetInvalid("GUEST");
  if (target.household.status !== "ACTIVE") throw targetInvalid("NOT_ACTIVE");
  if (target.household.currency !== source.household.currency) throw targetInvalid("CURRENCY");
  if (!target.canAccessModule("expenses")) throw targetInvalid("MODULE_DISABLED");
  requirePermission(target, "expenses.expense.create");
}

/** El gasto ya no está en `source`: 409 con dónde está si se pasó a otro hogar (CA4); si no, 404. */
async function missingExpense(source: HouseholdContext, expenseId: string): Promise<Error> {
  const moved = await source.db.selectFrom("expenses_shared_expense").select(["targetHouseholdId", "targetExpenseId"]).where("expenseId", "=", expenseId).executeTakeFirst();
  if (!moved) return new NotFoundError("Gasto no encontrado");
  return new PolicyError("EXPENSE_ALREADY_SHARED", "El gasto ya está en un hogar compartido", { targetHouseholdId: moved.targetHouseholdId, expenseId: moved.targetExpenseId });
}

const hasDocuments = () => new PolicyError("EXPENSE_HAS_DOCUMENTS", "El gasto tiene documentos en el archivador");
const documentsOf = async (ctx: HouseholdContext, expenseId: string) => (await countDocumentsOf(ctx.db, expenseRef(expenseId), [expenseId])).get(expenseId) ?? 0;

/**
 * Pasa un gasto personal a otro hogar de quien llama. Irreversible. En el destino es un alta normal
 * (validaciones, reparto predeterminado, asiento, tutores, actividad) y en el origen un borrado normal, salvo
 * que la lápida de su huella es `MOVED` y el evento, `expenses.expense.shared`, que solo sale allí.
 *
 * Un destino ajeno, inexistente o fuera del alcance de la clave de API responde 404 antes que nada. Dos
 * peticiones a la vez: la segunda espera al gasto bloqueado, ya no lo encuentra y recibe el 409.
 */
export async function shareExpense(source: HouseholdContext, input: ExpenseShareInput & { expenseId: string }, t: Translate): Promise<ExpenseShareOutput> {
  requirePermission(source, "expenses.expense.update");
  requirePermission(source, "expenses.expense.delete");
  if (source.household.type !== "PERSONAL") throw targetInvalid("NOT_PERSONAL_SOURCE");
  requireActiveHousehold(source);
  const target = await loadOwnHousehold(source, input.targetHouseholdId);
  // Un reintento dice dónde está el gasto aunque el destino ya no admita gastos nuevos.
  if (!(await findExpense(source.db, input.expenseId))) throw await missingExpense(source, input.expenseId);
  assertTarget(source, target);

  const copies: Array<Parameters<typeof discardUnsavedCopy>[1]> = [];
  try {
    return await inBothHouseholds(source, target, (from, to) => move(from, to, input, t, (copy) => copies.push(copy)));
  } catch (error) {
    // La fila de la copia se ha deshecho con la transacción; su fichero, no.
    for (const copy of copies) {
      await discardUnsavedCopy(target, copy).catch((failure: unknown) => logger.error({ err: failure, attachmentId: copy.id }, "no se ha podido retirar la copia de un ticket"));
    }
    throw error;
  }
}

async function move(from: HouseholdContext, to: HouseholdContext, input: ExpenseShareInput & { expenseId: string }, t: Translate, copied: (copy: Parameters<typeof discardUnsavedCopy>[1]) => void): Promise<ExpenseShareOutput> {
  const locked = await lockExpenseAndOrigin(from.db, input.expenseId);
  const row = locked && (await findExpense(from.db, input.expenseId));
  if (!row) throw await missingExpense(from, input.expenseId);
  if (input.expectedUpdatedAt !== undefined && new Date(input.expectedUpdatedAt).getTime() !== row.updatedAt.getTime()) {
    throw new PolicyError("EXPENSE_CONFLICT", "El gasto ha cambiado desde que se cargó", { updatedAt: instantFromDb(row.updatedAt) });
  }
  if ((await documentsOf(from, row.id)) > 0) throw hasDocuments();
  const series = await firstOccurrenceSeries(from, row);
  const rule = series && validRecurrence(to, series);

  const categoryId = input.categoryId ?? (await sameCategory(from, to, row.categoryId));
  const { tagIds, discardedTags } = await matchTags(to, row.tags.map((tag) => tag.name));
  // Los asignados de cada línea no pasan: en el hogar personal solo hay una persona.
  const lines = (await getReceiptLines(from, { expenseId: row.id })).items.map(({ description, quantity, unitPriceCents, totalCents }) => ({ description, quantity, unitPriceCents, totalCents, assigneeMemberIds: [] }));
  let attachmentId: string | null = null;
  // Una foto borrada en el núcleo que Gastos aún no ha soltado ya no es un ticket.
  if (row.receiptAttachmentId && !(await goneAttachments(from, [row.receiptAttachmentId])).has(row.receiptAttachmentId)) {
    const copy = await copyToHousehold(from, to, row.receiptAttachmentId);
    copied(copy);
    attachmentId = copy.id;
  }

  let expense = await createExpense(
    to,
    {
      description: row.description,
      amountCents: row.amountCents,
      date: row.date,
      notes: row.notes,
      categoryId,
      tagIds,
      ...(input.paidByMemberId === undefined ? {} : { paidByMemberId: input.paidByMemberId }),
      ...(input.split === undefined ? {} : { split: input.split }),
      receipt: { lines, ...(attachmentId === null ? {} : { attachmentId }) },
    },
    t,
    undefined,
    { keepDate: true },
  );
  await assertStillOpen(to);
  if (series && rule) {
    await moveSeries(from, to, series, rule, expense, input.split === undefined);
    expense = await reloadExpense(to, to.db, expense.id, await loadMembers(to.db), t);
  }

  await eraseExpense(from, from.db, row, locked?.importFingerprint ?? null, { movedExpenseId: expense.id });
  await from.db
    .insertInto("expenses_shared_expense")
    .values({ id: createId(), expenseId: row.id, targetHouseholdId: to.householdId, targetExpenseId: expense.id, createdAt: from.now })
    .execute();
  await emit(from, "expenses.expense.shared", { expenseId: row.id, targetHouseholdId: to.householdId }, { tx: from.db, ref: expenseRef(row.id), summaryParams: { description: row.description } });
  // Otra vez, ya con la clave que toma quien crea un documento: uno archivado mientras tanto quedaría sin dueño.
  await lockSeries(from.db);
  if ((await documentsOf(from, row.id)) > 0) throw hasDocuments();
  return { householdId: to.householdId, expense, discardedTags };
}

/** El hogar de destino pudo cerrarse, o echar a quien llama, después de leer su contexto. El alta ya lo tiene bloqueado. */
async function assertStillOpen(target: HouseholdContext): Promise<void> {
  const household = await target.db.selectFrom("core_household").select("status").executeTakeFirst();
  const member = await target.db.selectFrom("core_member").select("status").where("id", "=", target.member.id).executeTakeFirst();
  if (!household || member?.status !== "ACTIVE") throw new NotFoundError("Hogar no encontrado");
  if (household.status !== "ACTIVE") throw targetInvalid("NOT_ACTIVE");
}

/** La categoría del destino con la misma `key` (CA3). El error no dice cuál falta. */
async function sameCategory(from: HouseholdContext, to: HouseholdContext, categoryId: string): Promise<string> {
  const own = await from.db.selectFrom("expenses_category").select("key").where("id", "=", categoryId).executeTakeFirst();
  const match = own && (await loadEffectiveCategories(to.db)).find((category) => category.key === own.key);
  if (!match) throw new ExpenseInputError("CATEGORY_REQUIRED", "Su categoría no existe en el hogar de destino: hay que elegir una");
  return match.id;
}

/** Etiquetas del destino con el mismo nombre; las demás se quedan sin poner y se dicen (CA3). */
async function matchTags(to: HouseholdContext, names: readonly string[]): Promise<{ tagIds: string[]; discardedTags: string[] }> {
  if (names.length === 0) return { tagIds: [], discardedTags: [] };
  const found = await to.db.selectFrom("expenses_tag").select(["id", "nameNormalized"]).where("nameNormalized", "in", names.map(normalizeTagName)).execute();
  const byName = new Map(found.map((tag) => [tag.nameNormalized, tag.id]));
  return { tagIds: names.flatMap((name) => byName.get(normalizeTagName(name)) ?? []), discardedTags: names.filter((name) => !byName.has(normalizeTagName(name))) };
}

/**
 * La serie que se muda con el gasto (CA5): solo si él es su PRIMERA ocurrencia y sigue activa. Queda
 * bloqueada antes de leer su próxima fecha: el trabajo que crea las ocurrencias espera y la encuentra terminada.
 */
async function firstOccurrenceSeries(from: HouseholdContext, row: ExpenseRow) {
  if (row.seriesId === null) return null;
  const series = await from.db
    .selectFrom("expenses_recurring_series")
    .select(["id", "description", "amountCents", "notes", "unit", "every", "anchorDay", "startDate", "endDate", "nextRunDate", "status"])
    .where("id", "=", row.seriesId)
    .forUpdate()
    .executeTakeFirst();
  return series?.status === "ACTIVE" && row.occurrenceDate === series.startDate ? series : null;
}

/**
 * Termina la serie de origen y crea la del destino, con el gasto nuevo como primera ocurrencia y el mismo
 * ancla. Conserva su importe, descripción y notas, que pueden no ser ya los del gasto; pagador, reparto,
 * categoría y etiquetas son los del gasto en el destino. La próxima fecha es posterior a hoy allí y nunca una que
 * la de origen ya haya creado: las atrasadas no se recuperan.
 */
async function moveSeries(
  from: HouseholdContext,
  to: HouseholdContext,
  series: NonNullable<Awaited<ReturnType<typeof firstOccurrenceSeries>>>,
  rule: ReturnType<typeof validRecurrence>,
  expense: Expense,
  allParticipants: boolean,
): Promise<void> {
  await endSeriesIn(from, from.db, series.id);
  const today = todayIn(to.household.timezone, to.now);
  const lastCreated = addToPlainDate(series.nextRunDate, { days: -1 });
  const nextRunDate = nextOccurrenceAfter(series, today > lastCreated ? today : lastCreated);
  if (nextRunDate === null) return;
  const splitStrategy = expense.splitStrategy;
  const own = expense.splits.map(({ memberId, amountCents, inputValue }) => ({ memberId, amountCents, inputValue }));
  // «Por líneas» se guarda como importes fijos: con otro importe, en la misma proporción.
  const parts =
    series.amountCents === expense.amountCents
      ? own
      : fromDomain(() =>
          recalculateExpenseSplit(
            series.amountCents,
            splitStrategy === "ITEMIZED" ? "CUSTOM" : splitStrategy,
            own.map((part) => ({ ...part, active: true })),
          ),
        );
  const id = await insertSeries(
    to,
    to.db,
    {
      description: series.description,
      amountCents: series.amountCents,
      notes: series.notes,
      categoryId: expense.categoryId,
      paidByMemberId: expense.paidByMemberId,
      tagIds: expense.tags.map((tag) => tag.id),
      splitStrategy,
      parts,
      allParticipants,
    },
    rule,
    { startDate: series.startDate, nextRunDate, anchorDay: series.anchorDay },
  );
  if (series.endDate !== null) await to.db.updateTable("expenses_recurring_series").set({ endDate: series.endDate }).where("id", "=", id).execute();
  await to.db.updateTable("expenses_expense").set({ seriesId: id, occurrenceDate: series.startDate }).where("id", "=", expense.id).execute();
}
