import type { Page } from "@fogarr/core/contract";
import { NotFoundError, PolicyError, type EntityRef } from "@fogarr/core/kernel";
import { todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { searchText } from "@fogarr/module-expenses/domain/categories";
import {
  anchorDayOf,
  dueOccurrences,
  EXPENSE_RECURRING_FAILURES,
  nextOccurrenceAfter,
  normalizeRecurrence,
  type ExpenseRecurringFailure,
  type ExpenseRecurringUnit,
} from "@fogarr/module-expenses/domain/recurring";
import { computeSplit, defaultSplit, SplitError, type SplitPart } from "@fogarr/module-expenses/domain/splits";
import type { Expense, RecurrenceInput, RecurringSeries } from "@fogarr/module-expenses/domain/types";
import { instantFromDb, type TenantDb } from "@/core/db";
import { emit, emitFrom } from "@/core/events";
import type { HouseholdJobScope } from "@/core/jobs";
import type { HouseholdContext } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { requirePermission } from "@/core/permissions";
import { fromDomain, isUniqueViolation, requireActiveHousehold, requireNotEphemeral } from "./errors";
import { insertShares, sharesOf, writeTags, type ExpenseShares } from "./expenses.repo";
import { publishExpenseLedger } from "./ledger";
import { lockActiveMembers } from "./locks";
import { loadGuardians, loadMembers, loadProfiles, type HouseholdMember } from "./members";

// Gastos recurrentes (docs/spec/02-gastos.md, RF-GAS-51). Una serie guarda el contenido de
// cada ocurrencia y su regla; nace desde un gasto (que es su primera ocurrencia) y nunca se
// borra: termina. Las ocurrencias las crea el trabajo `expenses.recurring.materialize`
// (`recurring.job.ts`), que llama a `materializeHousehold` por cada hogar.

const SERIES_COLUMNS = [
  "id",
  "description",
  "amountCents",
  "categoryId",
  "paidByMemberId",
  "splitStrategy",
  "notes",
  "allParticipants",
  "tagIds",
  "unit",
  "every",
  "anchorDay",
  "startDate",
  "endDate",
  "nextRunDate",
  "status",
  "failureCode",
  "failedAt",
  "createdByMemberId",
  "createdAt",
  "updatedAt",
] as const;

const OCCURRENCE_UNIQUE = "expenses_expense_householdId_seriesId_occurrenceDate_key";

export const seriesRef = (seriesId: string): EntityRef => ({ moduleId: "expenses", entityType: "recurringSeries", entityId: seriesId });

function findSeriesRows(db: TenantDb, ids?: readonly string[]) {
  let query = db.selectFrom("expenses_recurring_series").select(SERIES_COLUMNS);
  if (ids) query = query.where("id", "in", [...ids]);
  return query.execute();
}

type SeriesRow = Awaited<ReturnType<typeof findSeriesRows>>[number];
type StoredPart = { seriesId: string; memberId: string; amountCents: number | null; inputValue: number | null };

async function findSeriesParts(db: TenantDb, seriesIds: readonly string[]): Promise<StoredPart[]> {
  if (seriesIds.length === 0) return [];
  return db.selectFrom("expenses_recurring_split").select(["seriesId", "memberId", "amountCents", "inputValue"]).where("seriesId", "in", [...seriesIds]).execute();
}

function toSeries(row: SeriesRow, parts: readonly StoredPart[], order: ReadonlyMap<string, number>, currency: string): RecurringSeries {
  const failure = EXPENSE_RECURRING_FAILURES.find((code) => code === row.failureCode);
  return {
    id: row.id,
    description: row.description,
    amountCents: row.amountCents,
    currency,
    categoryId: row.categoryId,
    paidByMemberId: row.paidByMemberId,
    splitStrategy: row.splitStrategy,
    allParticipants: row.allParticipants,
    // En orden canónico de miembros, como las partes de un gasto (RF-GAS-16).
    splits: parts
      .filter((part) => part.seriesId === row.id)
      .sort((a, b) => (order.get(a.memberId) ?? 0) - (order.get(b.memberId) ?? 0))
      .map((part) => ({ memberId: part.memberId, amountCents: part.amountCents, inputValue: part.inputValue })),
    notes: row.notes,
    tagIds: row.tagIds,
    unit: row.unit,
    every: row.every,
    anchorDay: row.anchorDay,
    startDate: row.startDate,
    endDate: row.endDate,
    nextRunDate: row.nextRunDate,
    status: row.status,
    // Un código que esta versión no conoce se muestra como fallo genérico del reparto.
    failureCode: row.failureCode === null ? null : (failure ?? "SPLIT_INVALID"),
    failedAt: row.failedAt ? instantFromDb(row.failedAt) : null,
    createdByMemberId: row.createdByMemberId,
    createdAt: instantFromDb(row.createdAt),
    updatedAt: instantFromDb(row.updatedAt),
  };
}

export async function loadSeries(ctx: HouseholdContext, db: TenantDb, ids?: readonly string[]): Promise<RecurringSeries[]> {
  const rows = await findSeriesRows(db, ids);
  const [parts, members] = await Promise.all([findSeriesParts(db, rows.map((row) => row.id)), loadMembers(db)]);
  const order = new Map(members.map((member, index) => [member.id, index]));
  return rows.map((row) => toSeries(row, parts, order, ctx.household.currency));
}

/** Series del hogar: primero las activas, por próxima fecha; después las pausadas y las terminadas. */
export async function listSeries(ctx: HouseholdContext): Promise<Page<RecurringSeries>> {
  requirePermission(ctx, "expenses.recurring.read");
  const rank = (status: string) => (status === "ACTIVE" ? 0 : status === "PAUSED" ? 1 : 2);
  const items = (await loadSeries(ctx, ctx.db)).sort(
    (a, b) => rank(a.status) - rank(b.status) || (a.nextRunDate < b.nextRunDate ? -1 : a.nextRunDate > b.nextRunDate ? 1 : 0) || (a.id < b.id ? -1 : 1),
  );
  return { items, nextCursor: null };
}

export async function getSeries(ctx: HouseholdContext, input: { seriesId: string }): Promise<RecurringSeries> {
  requirePermission(ctx, "expenses.recurring.read");
  const [series] = await loadSeries(ctx, ctx.db, [input.seriesId]);
  if (!series) throw new NotFoundError("Serie no encontrada");
  return series;
}

/** La serie de un gasto, resumida, para su detalle. Nulo si no tiene o si ya no existe. */
export async function recurrenceOf(db: TenantDb, seriesId: string | null): Promise<Expense["recurrence"]> {
  if (seriesId === null) return null;
  const row = await db.selectFrom("expenses_recurring_series").select(["id", "unit", "every", "status", "nextRunDate"]).where("id", "=", seriesId).executeTakeFirst();
  return row ? { seriesId: row.id, unit: row.unit, every: row.every, status: row.status, nextRunDate: row.nextRunDate } : null;
}

/** Valida la regla y que quien llama puede crear series en este hogar (RF-GAS-51). */
export function validRecurrence(ctx: HouseholdContext, input: RecurrenceInput): { unit: ExpenseRecurringUnit; every: number } {
  requirePermission(ctx, "expenses.recurring.manage");
  requireNotEphemeral(ctx.household);
  return fromDomain(() => normalizeRecurrence(input));
}

/** Contenido de una serie: lo que copia cada ocurrencia (CA5). */
export interface SeriesContent {
  description: string;
  amountCents: number;
  categoryId: string;
  paidByMemberId: string;
  splitStrategy: string;
  parts: readonly SplitPart[];
  notes: string | null;
  tagIds: readonly string[];
  /** Sin lista de participantes: cada ocurrencia usa los vigentes ese día (CA6). */
  allParticipants: boolean;
}

export interface SeriesSource extends SeriesContent {
  expenseId: string;
  /** Fecha del gasto: el ancla de la serie. */
  date: PlainDate;
}

/**
 * Escribe una serie nueva con su reparto y emite `expenses.recurringSeries.created`, DENTRO de
 * la transacción de quien llama. `startDate` es el ancla (de ella se calculan todas las fechas)
 * y `nextRunDate`, la primera que creará el trabajo. De un gasto «Por líneas» conserva la parte
 * de cada uno como importes fijos (`CUSTOM`).
 */
export async function insertSeries(
  ctx: HouseholdContext,
  tx: TenantDb,
  content: SeriesContent,
  rule: { unit: ExpenseRecurringUnit; every: number },
  dates: { startDate: PlainDate; nextRunDate: PlainDate; anchorDay: number | null },
): Promise<string> {
  const id = createId();
  const itemized = content.splitStrategy === "ITEMIZED";
  const splitStrategy = (itemized ? "CUSTOM" : content.splitStrategy) as "EQUAL" | "CUSTOM" | "EXCLUSIVE" | "PERCENT" | "SHARES";
  const allParticipants = content.allParticipants && (splitStrategy === "EQUAL" || splitStrategy === "SHARES");
  await tx
    .insertInto("expenses_recurring_series")
    .values({
      id,
      description: content.description,
      amountCents: content.amountCents,
      categoryId: content.categoryId,
      paidByMemberId: content.paidByMemberId,
      splitStrategy,
      notes: content.notes,
      allParticipants,
      tagIds: [...content.tagIds],
      unit: rule.unit,
      every: rule.every,
      anchorDay: dates.anchorDay,
      startDate: dates.startDate,
      nextRunDate: dates.nextRunDate,
      status: "ACTIVE",
      createdByMemberId: ctx.member.id,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .execute();
  if (!allParticipants) {
    await tx
      .insertInto("expenses_recurring_split")
      .values(content.parts.map((part) => ({ id: createId(), seriesId: id, memberId: part.memberId, amountCents: part.amountCents, inputValue: itemized ? null : part.inputValue, createdAt: ctx.now })))
      .execute();
  }
  await emit(ctx, "expenses.recurringSeries.created", { seriesId: id }, { tx, ref: seriesRef(id), summaryParams: { description: content.description }, changes: { unit: { from: null, to: rule.unit }, every: { from: null, to: rule.every } } });
  return id;
}

/**
 * Crea la serie de un gasto, DENTRO de la transacción que lo escribe: el gasto queda como su
 * primera ocurrencia (`seriesId`, `occurrenceDate` = su fecha) y la próxima se programa
 * desde esa fecha. La serie copia descripción, importe, categoría, pagador, reparto, notas y
 * etiquetas (CA5); no el ticket ni sus líneas.
 */
export async function createSeriesFromExpense(ctx: HouseholdContext, tx: TenantDb, source: SeriesSource, rule: { unit: ExpenseRecurringUnit; every: number }): Promise<string> {
  requirePermission(ctx, "expenses.recurring.manage");
  const nextRunDate = nextOccurrenceAfter({ ...rule, startDate: source.date }, source.date);
  if (nextRunDate === null) throw new Error("Una serie sin fecha de fin siempre tiene siguiente ocurrencia");
  const id = await insertSeries(ctx, tx, source, rule, { startDate: source.date, nextRunDate, anchorDay: anchorDayOf(rule.unit, source.date) });
  await tx.updateTable("expenses_expense").set({ seriesId: id, occurrenceDate: source.date, updatedAt: ctx.now }).where("id", "=", source.expenseId).execute();
  return id;
}

/**
 * Crea una serie SIN gasto inicial que sustituye a otra (CA12), dentro de la transacción que
 * termina la antigua: su primera ocurrencia es `startDate` y la crea el trabajo. `anchorDay`
 * sale de `replacementAnchorDay` (conserva el de la antigua si empieza en una de sus fechas).
 */
export async function createReplacementSeries(
  ctx: HouseholdContext,
  tx: TenantDb,
  content: SeriesContent,
  rule: { unit: ExpenseRecurringUnit; every: number },
  dates: { startDate: PlainDate; anchorDay: number | null },
): Promise<string> {
  requirePermission(ctx, "expenses.recurring.manage");
  return insertSeries(ctx, tx, content, rule, { startDate: dates.startDate, nextRunDate: dates.startDate, anchorDay: dates.anchorDay });
}

/**
 * Termina una serie dentro de una transacción (CA8): queda `ENDED`, nunca se borra, y las
 * ocurrencias creadas se conservan. La transición es condicional: terminar una serie ya
 * terminada no hace nada ni deja rastro. Devuelve si la terminó.
 */
export async function endSeriesIn(ctx: HouseholdContext, tx: TenantDb, seriesId: string): Promise<boolean> {
  requirePermission(ctx, "expenses.recurring.manage");
  const ended = await tx
    .updateTable("expenses_recurring_series")
    .set({ status: "ENDED", failureCode: null, failedAt: null, updatedAt: ctx.now })
    .where("id", "=", seriesId)
    .where("status", "<>", "ENDED")
    .returning(["id", "description"])
    .executeTakeFirst();
  if (!ended) return false;
  await emit(ctx, "expenses.recurringSeries.ended", { seriesId }, { tx, ref: seriesRef(seriesId), summaryParams: { description: ended.description }, changes: { status: { from: "ACTIVE", to: "ENDED" } } });
  return true;
}

/** Termina una serie (`contract.expenses.recurring.end`). Es una acción de intención: repetirla no falla. */
export async function endSeries(ctx: HouseholdContext, input: { seriesId: string }): Promise<RecurringSeries> {
  requirePermission(ctx, "expenses.recurring.manage");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    const exists = await tx.selectFrom("expenses_recurring_series").select("id").where("id", "=", input.seriesId).executeTakeFirst();
    if (!exists) throw new NotFoundError("Serie no encontrada");
    await endSeriesIn(ctx, tx, input.seriesId);
    const [series] = await loadSeries(ctx, tx, [input.seriesId]);
    if (!series) throw new Error("La serie recién terminada no aparece");
    return series;
  });
}

/** Un gasto ya pertenece a una serie viva: no se le puede poner otra regla (409). */
export const alreadyRecurring = () => new PolicyError("ALREADY_RECURRING", "El gasto ya pertenece a una serie activa");

// ---------------------------------------------------------------------------------------
// Materialización (la ejecuta el trabajo, sin miembro ni permisos: `HouseholdJobScope`)

/** La ocurrencia no se puede crear tal como está la serie: se deshace y la serie queda marcada. */
class SeriesFailure extends Error {
  constructor(readonly code: ExpenseRecurringFailure) {
    super(code);
    this.name = "SeriesFailure";
  }
}

export interface MaterializeResult {
  /** Ocurrencias creadas en esta pasada. */
  created: number;
  /** Series que no pudieron crear su ocurrencia pendiente y quedan a la espera. */
  failed: number;
}

/**
 * Parte de cada uno en una ocurrencia. Con «todos» (CA6), el reparto predeterminado sobre
 * los miembros vigentes HOY, con la estrategia de la serie; si no, las partes guardadas, al
 * céntimo, siempre que todos sigan siendo miembros: a quien ya salió no se le carga nada.
 */
async function occurrenceParts(tx: TenantDb, series: SeriesRow, members: readonly HouseholdMember[]): Promise<SplitPart[]> {
  const active = members.filter((member) => member.active).map((member) => member.id);
  if (!active.includes(series.paidByMemberId)) throw new SeriesFailure("PAYER_LEFT");
  try {
    if (series.allParticipants) {
      const strategy = series.splitStrategy === "SHARES" ? "SHARES" : "EQUAL";
      return computeSplit(series.amountCents, defaultSplit(strategy, await loadProfiles(tx, members)), active);
    }
    const stored = await findSeriesParts(tx, [series.id]);
    if (stored.length === 0) throw new SeriesFailure("NO_PARTICIPANTS");
    if (stored.some((part) => !active.includes(part.memberId))) throw new SeriesFailure("PARTICIPANT_LEFT");
    const order = new Map(members.map((member, index) => [member.id, index]));
    const parts = stored
      .sort((a, b) => (order.get(a.memberId) ?? 0) - (order.get(b.memberId) ?? 0))
      .map((part) => ({ memberId: part.memberId, amountCents: part.amountCents ?? -1, inputValue: part.inputValue }));
    // Si el reparto guardado no cuadra con el importe, la ocurrencia se revierte (CA5).
    if (parts.some((part) => part.amountCents < 0) || parts.reduce((sum, part) => sum + part.amountCents, 0) !== series.amountCents) throw new SeriesFailure("SPLIT_INVALID");
    return parts;
  } catch (error) {
    // Ningún miembro entra ya en el reparto por defecto.
    if (error instanceof SplitError) throw new SeriesFailure(error.code === "SPLIT_REQUIRED" ? "NO_PARTICIPANTS" : "SPLIT_INVALID");
    throw error;
  }
}

/**
 * Reparto de una ocurrencia, con los tutores de HOY (RF-GAS-19): la serie guarda partes, no a quién se
 * cargan. La pertenencia y los tutores quedan congelados hasta confirmar, como en un alta a mano.
 */
async function occurrenceShares(tx: TenantDb, series: SeriesRow): Promise<ExpenseShares> {
  await lockActiveMembers(tx);
  const members = await loadMembers(tx);
  return sharesOf(await occurrenceParts(tx, series, members), await loadGuardians(tx, members));
}

/**
 * Crea UNA ocurrencia, en una transacción: reclama la fecha, escribe el gasto con sus partes,
 * sus etiquetas y su asiento, y emite el evento.
 *
 * La reclamación es una actualización condicional (CA3): `nextRunDate` solo avanza si sigue
 * valiendo la fecha que se va a crear. Dos ejecuciones simultáneas compiten por esa fila: la
 * segunda espera a la primera, ve que la fecha ya avanzó y no hace nada. Además, el índice
 * único `(seriesId, occurrenceDate)` impide dos gastos para la misma fecha programada.
 */
async function materializeOccurrence(scope: HouseholdJobScope, seriesId: string, due: PlainDate, following: PlainDate | null): Promise<"created" | "skipped"> {
  const advance = { nextRunDate: following ?? due, status: following === null ? ("ENDED" as const) : ("ACTIVE" as const), failureCode: null, failedAt: null, updatedAt: scope.now };
  const claim = (db: TenantDb) => db.updateTable("expenses_recurring_series").set(advance).where("id", "=", seriesId).where("status", "=", "ACTIVE").where("nextRunDate", "=", due);
  try {
    return await scope.db.transaction(async (tx) => {
      const series = await claim(tx).returning(SERIES_COLUMNS).executeTakeFirst();
      if (!series) return "skipped";

      const shares = await occurrenceShares(tx, series);
      const tagIds = series.tagIds.length === 0 ? [] : (await tx.selectFrom("expenses_tag").select("id").where("id", "in", series.tagIds).execute()).map((tag) => tag.id);
      const id = createId();
      await tx
        .insertInto("expenses_expense")
        .values({
          id,
          description: series.description,
          descriptionSearch: searchText(series.description),
          amountCents: series.amountCents,
          currency: scope.household.currency,
          date: due,
          categoryId: series.categoryId,
          paidByMemberId: series.paidByMemberId,
          // Quien creó la serie: la ocurrencia es «suya» a efectos de editarla o borrarla. La
          // actividad, en cambio, la firma el sistema (nadie hizo nada hoy).
          createdByMemberId: series.createdByMemberId,
          splitStrategy: series.splitStrategy,
          notes: series.notes,
          seriesId: series.id,
          occurrenceDate: due,
          createdAt: scope.now,
          updatedAt: scope.now,
        })
        .execute();
      await insertShares(tx, [{ id, shares }], scope.now);
      await writeTags(tx, id, tagIds, scope.now);
      // Lanza si las partes no suman el importe: se revierte la ocurrencia entera (CA5).
      await publishExpenseLedger(tx, { id, amountCents: series.amountCents, date: due, paidByMemberId: series.paidByMemberId, shares }, scope.now);
      const source = { ...scope, db: tx };
      await emitFrom(
        source,
        "expenses.expense.created",
        { expenseId: id, amountCents: series.amountCents, paidByMemberId: series.paidByMemberId, seriesId: series.id },
        { ref: { moduleId: "expenses", entityType: "expense", entityId: id }, summaryKey: "expenses.activity.expense.recurred", summaryParams: { description: series.description } },
      );
      if (following === null) {
        await emitFrom(source, "expenses.recurringSeries.ended", { seriesId: series.id }, { ref: seriesRef(series.id), summaryParams: { description: series.description }, changes: { status: { from: "ACTIVE", to: "ENDED" } } });
      }
      return "created";
    });
  } catch (error) {
    // Ya existe un gasto de esta serie para esa fecha programada: la ocurrencia está hecha.
    // Solo queda avanzar la serie (si otro proceso no lo ha hecho ya).
    if (!isUniqueViolation(error, OCCURRENCE_UNIQUE)) throw error;
    await claim(scope.db).execute();
    return "skipped";
  }
}

/**
 * Descripción para el texto del aviso. Admite 200 caracteres contados como puntos de código,
 * pero un parámetro de `notify` mide unidades UTF-16: una llena de emojis se recorta para que
 * el aviso no impida anotar el fallo.
 */
const noticeDescription = (description: string) => (description.length <= 200 ? description : Array.from(description).slice(0, 100).join(""));

/**
 * Anota por qué no se pudo crear la ocurrencia pendiente (CA10) y avisa a `OWNER` y `ADMIN`
 * (CA13, RF-GAS-60 CA4), en una transacción: la reclamación ya se deshizo y la serie sigue en
 * la misma fecha.
 *
 * Solo avisa quien marca de verdad. La condición mira el motivo GUARDADO, no el que se leyó al
 * empezar la pasada: los reintentos y las ejecuciones simultáneas no repiten el aviso, y sí hay
 * otro si la ocurrencia anterior se creó (y limpió la marca) en esta misma pasada.
 *
 * Una serie marcada sin `failureNotifiedAt` viene de antes de que existiera el aviso: avisa una
 * vez, sin cambiar desde cuándo falla. Lo recuerda la serie y no el aviso, que se borra a los 90 días.
 */
async function markFailure(scope: HouseholdJobScope, seriesId: string, due: PlainDate, code: ExpenseRecurringFailure): Promise<void> {
  await scope.db.transaction(async (tx) => {
    const marked = await tx
      .updateTable("expenses_recurring_series")
      .set((eb) => ({
        failureCode: code,
        failedAt: eb.case().when("failureCode", "=", code).then(eb.ref("failedAt")).else(scope.now).end(),
        failureNotifiedAt: scope.now,
        updatedAt: scope.now,
      }))
      .where("id", "=", seriesId)
      .where("status", "=", "ACTIVE")
      .where("nextRunDate", "=", due)
      .where((eb) => eb.or([eb("failureCode", "is", null), eb("failureCode", "<>", code), eb("failureNotifiedAt", "is", null)]))
      .returning(["description", "failedAt"])
      .executeTakeFirst();
    if (!marked?.failedAt) return;
    const admins = await tx.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").where("role", "in", ["OWNER", "ADMIN"]).execute();
    await notifyFrom(
      { householdId: scope.householdId, db: tx, actorMemberId: null, now: scope.now },
      {
        type: "expenses.recurring.failed",
        recipients: admins.map((member) => member.id),
        titleKey: "expenses.notifications.recurringFailed.title",
        bodyKey: "expenses.notifications.recurringFailed.body",
        params: { description: noticeDescription(marked.description) },
        ref: seriesRef(seriesId),
        dedupeKey: `expenses.recurring:${seriesId}:failed:${instantFromDb(marked.failedAt)}`,
        // Solo dentro de fogarr (§8.4).
        push: false,
      },
    );
  });
}

/**
 * Crea las ocurrencias vencidas de las series de UN hogar (RF-GAS-51): cada una con su fecha
 * programada, de la más antigua a la más reciente, como mucho 60 por serie y pasada (CA4).
 * «Hoy» es el día en la zona horaria del hogar. Es idempotente: repetirla, o ejecutarla a la
 * vez en dos procesos, no crea nada de más.
 *
 * Solo trabaja en hogares `ACTIVE` (CA7, RF-GAS-09): en uno archivado o cerrado para
 * liquidar no hace nada y, al volver a `ACTIVE`, recupera lo atrasado. Una serie cuyo pagador
 * (o un participante de su lista) ya no es miembro no crea la ocurrencia: queda marcada con
 * el motivo y a la espera, sin avanzar, hasta que se resuelva o se termine, y los
 * administradores reciben un aviso (CA13).
 */
export async function materializeHousehold(scope: HouseholdJobScope): Promise<MaterializeResult> {
  const result: MaterializeResult = { created: 0, failed: 0 };
  if (scope.household.status !== "ACTIVE" || scope.household.type === "EPHEMERAL") return result;
  const today = todayIn(scope.household.timezone, scope.now);
  const due = await scope.db
    .selectFrom("expenses_recurring_series")
    .select(["id", "unit", "every", "startDate", "anchorDay", "endDate", "nextRunDate", "status"])
    .where("status", "=", "ACTIVE")
    .where("nextRunDate", "<=", today)
    .orderBy("nextRunDate", "asc")
    .orderBy("id", "asc")
    .execute();

  for (const series of due) {
    const plan = dueOccurrences(series, today);
    for (const [index, date] of plan.dates.entries()) {
      try {
        const outcome = await materializeOccurrence(scope, series.id, date, plan.following[index] ?? null);
        // Otro proceso se ha hecho cargo de esta serie: se le deja el resto.
        if (outcome === "skipped") break;
        result.created += 1;
      } catch (error) {
        if (!(error instanceof SeriesFailure)) throw error;
        result.failed += 1;
        await markFailure(scope, series.id, date, error.code);
        break;
      }
    }
  }
  return result;
}
