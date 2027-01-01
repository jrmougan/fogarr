import { ConflictError, ForbiddenError, NotFoundError, PolicyError } from "@fogarr/core/kernel";
import type { Page } from "@fogarr/core/contract";
import { isPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import { formatMoney } from "@fogarr/core/lib/money";
import { debtorsOf, expensePayments, type ExpensePayment, type PayableExpense } from "@fogarr/module-expenses/domain/expense-payments";
import { latestExpenseDate } from "@fogarr/module-expenses/domain/policy";
import {
  canCreateSettlement,
  DEFAULT_SETTLEMENT_METHOD,
  initialSettlementStatus,
  SETTLEMENT_METHODS,
  SETTLEMENT_NOTE_MAX,
  settlementCapabilities,
  type SettlementActor,
  type SettlementCapabilities,
  type SettlementMethod,
  type SettlementStatus,
} from "@fogarr/module-expenses/domain/settlements";
import { MAX_AMOUNT_CENTS } from "@fogarr/module-expenses/domain/splits";
import type { Settlement, SettlementConfirmInput, SettlementCreateInput, SettlementListInput, SettlementRejectInput, SettlementUpdateInput } from "@fogarr/module-expenses/domain/types";
import { instantFromDb, keysetPage, toPage, type TenantDb } from "@/core/db";
import { emit, type ActivityChanges } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { notify } from "@/core/notifications";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError, isUniqueViolation } from "./errors";
import { findExpense } from "./expenses.repo";
import { rebalancePayment } from "./guardians.service";
import { publishSettlementLedger } from "./ledger";
import { loadMembers, type HouseholdMember } from "./members";
import { noticeDescription } from "./notice-description";
import { readSettings } from "./settings.service";
import { cancelSettlementEmail, settlementRef } from "./settlement-notices";

// Liquidaciones (docs/spec/02-gastos.md, apartado 3.5): pagos a cuenta entre dos miembros.
// Modelo de saldo corrido: un pago reduce la deuda neta; si se enlaza con un gasto (RF-GAS-79), el
// enlace solo informa. Y solo mueve el saldo cuando está CONFIRMADO. Toda escritura empieza por `requirePermission`,
// ocurre en UNA transacción (fila, asiento del libro mayor, evento con actividad y aviso) y
// cambia de estado con una actualización condicional: de dos resoluciones simultáneas, una
// gana y la otra recibe 409.
//
// Estado del hogar (RF-GAS-09): las liquidaciones se admiten en `ACTIVE` y en `SETTLING`
// («cerrado para liquidar»); en `ARCHIVED` las corta `requirePermission` con 409
// `HOUSEHOLD_NOT_WRITABLE`.

const COLUMNS = [
  "id",
  "fromMemberId",
  "toMemberId",
  "amountCents",
  "currency",
  "date",
  "method",
  "status",
  "origin",
  "note",
  "expenseId",
  "rejectionReason",
  "createdByMemberId",
  "resolvedByMemberId",
  "resolvedAt",
  "createdAt",
  "updatedAt",
] as const;

type SettlementRow = Awaited<ReturnType<typeof findSettlement>> & {};

/** Las columnas de un pago y la descripción del gasto que se paga con él (RF-GAS-79). */
function selectSettlements(db: TenantDb) {
  return db
    .selectFrom("expenses_settlement")
    .select(COLUMNS)
    .select((eb) => eb.selectFrom("expenses_expense").select("expenses_expense.description").whereRef("expenses_expense.id", "=", "expenses_settlement.expenseId").as("expenseDescription"));
}

function findSettlement(db: TenantDb, id: string) {
  return selectSettlements(db).where("id", "=", id).executeTakeFirst();
}

/**
 * Bloquea la fila hasta el final de la transacción: las escrituras de una misma liquidación van de una en una. El
 * hogar, antes: `setGuardians` lo tiene en exclusiva cuando cancela las propuestas de un menor.
 */
async function lockSettlement(tx: TenantDb, id: string) {
  await tx.selectFrom("core_household").select("id").forKeyShare().execute();
  return selectSettlements(tx).where("id", "=", id).forUpdate().executeTakeFirst();
}

const NO_CAPABILITIES: SettlementCapabilities = { update: false, cancel: false, confirm: false, reject: false, void: false };

function actorOf(ctx: HouseholdContext): SettlementActor {
  return { memberId: ctx.member.id, canManage: ctx.can("expenses.settlement.manage") };
}

function partyOf(members: ReadonlyMap<string, HouseholdMember>, memberId: string) {
  const member = members.get(memberId);
  return { hasAccount: member?.hasAccount ?? false, active: member?.active ?? false };
}

/** Lo que quien llama puede hacer: la regla del dominio, recortada por el permiso de cada acción. */
function capabilitiesOf(ctx: HouseholdContext, row: Pick<SettlementRow, "status" | "fromMemberId" | "toMemberId" | "createdByMemberId">, members: ReadonlyMap<string, HouseholdMember>): SettlementCapabilities {
  // Con el hogar archivado no hay escrituras (`ctx.can` ya las niega).
  if (ctx.household.status === "ARCHIVED") return NO_CAPABILITIES;
  const rule = settlementCapabilities(actorOf(ctx), { ...row, receiver: partyOf(members, row.toMemberId) });
  const edits = ctx.can("expenses.settlement.create");
  const resolves = ctx.can("expenses.settlement.confirm");
  return { update: rule.update && edits, cancel: rule.cancel && edits, confirm: rule.confirm && resolves, reject: rule.reject && resolves, void: rule.void && resolves };
}

function toSettlement(ctx: HouseholdContext, row: SettlementRow, members: ReadonlyMap<string, HouseholdMember>): Settlement {
  return {
    id: row.id,
    fromMemberId: row.fromMemberId,
    toMemberId: row.toMemberId,
    amountCents: row.amountCents,
    currency: row.currency,
    date: row.date,
    method: row.method,
    status: row.status,
    origin: row.origin,
    note: row.note,
    expense: row.expenseId !== null && row.expenseDescription !== null ? { id: row.expenseId, description: row.expenseDescription } : null,
    rejectionReason: row.rejectionReason,
    createdByMemberId: row.createdByMemberId,
    resolvedByMemberId: row.resolvedByMemberId,
    resolvedAt: instantFromDb(row.resolvedAt),
    createdAt: instantFromDb(row.createdAt),
    updatedAt: instantFromDb(row.updatedAt),
    can: capabilitiesOf(ctx, row, members),
  };
}

async function membersById(db: TenantDb): Promise<Map<string, HouseholdMember>> {
  return new Map((await loadMembers(db)).map((member) => [member.id, member]));
}

// ---------------------------------------------------------------------------------------
// Lecturas (RF-GAS-43). El permiso `expenses.settlement.read` lo aplica la cadena de guardas.

/** Historial por fecha descendente (y, a igualdad, por `id`), paginado por cursor; filtra por estado. */
export async function listSettlements(ctx: HouseholdContext, input: SettlementListInput): Promise<Page<Settlement>> {
  let query = selectSettlements(ctx.db);
  if (input.status?.length) query = query.where("status", "in", input.status);
  const [rows, members] = await Promise.all([
    keysetPage(query, {
      table: "expenses_settlement",
      orderBy: [
        { column: "date", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      query: input,
    }).execute(),
    membersById(ctx.db),
  ]);
  return toPage(rows, input, (row) => toSettlement(ctx, row, members));
}

export async function getSettlement(ctx: HouseholdContext, input: { settlementId: string }): Promise<Settlement> {
  const [row, members] = await Promise.all([findSettlement(ctx.db, input.settlementId), membersById(ctx.db)]);
  if (!row) throw new NotFoundError("Liquidación no encontrada");
  return toSettlement(ctx, row, members);
}

/**
 * Pagos que entran en la cronología de gastos (RF-GAS-07): los pendientes y los confirmados
 * cuya fecha cae en el tramo `(after, upTo]`, por fecha descendente. Los rechazados,
 * cancelados y anulados solo están en el historial.
 */
export async function settlementsForTimeline(
  ctx: HouseholdContext,
  range: { after?: string | undefined; upTo?: string | undefined; from?: string | undefined; to?: string | undefined; fromMemberId?: string | undefined },
): Promise<Settlement[]> {
  let query = selectSettlements(ctx.db).where("status", "in", ["PENDING", "CONFIRMED"]);
  if (range.after) query = query.where("date", ">", range.after);
  if (range.upTo) query = query.where("date", "<=", range.upTo);
  if (range.from) query = query.where("date", ">=", range.from);
  if (range.to) query = query.where("date", "<=", range.to);
  if (range.fromMemberId) query = query.where("fromMemberId", "=", range.fromMemberId);
  const [rows, members] = await Promise.all([query.orderBy("date", "desc").orderBy("id", "desc").execute(), membersById(ctx.db)]);
  return rows.map((row) => toSettlement(ctx, row, members));
}

// ---------------------------------------------------------------------------------------
// Validación del contenido: cada causa, su código

function validAmount(value: number): number {
  // Importe 0 → 422: las liquidaciones de 0 € no existen (RF-GAS-37 CA5).
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_AMOUNT_CENTS) throw new ExpenseInputError("INVALID_AMOUNT", "El importe debe ser un entero de céntimos mayor que cero");
  return value;
}

/** Fecha civil del pago: como la de un gasto, a lo sumo un día por delante de «hoy» en la zona del hogar. */
function validDate(ctx: HouseholdContext, value: string): string {
  if (!isPlainDate(value) || value > latestExpenseDate(todayIn(ctx.household.timezone, ctx.now))) throw new ExpenseInputError("INVALID_DATE", "La fecha no es válida o está a más de un día en el futuro");
  return value;
}

function validText(value: string | null | undefined, code: "INVALID_NOTE" | "INVALID_REASON"): string | null {
  const text = value?.trim() ?? "";
  if (Array.from(text).length > SETTLEMENT_NOTE_MAX) throw new ExpenseInputError(code, "El texto no puede pasar de 500 caracteres");
  return text.length > 0 ? text : null;
}

/** El método debe estar entre los activos del hogar (ajuste `settlementMethods`). */
function validMethod(value: string, enabled: readonly string[]): SettlementMethod {
  const method = SETTLEMENT_METHODS.find((candidate) => candidate === value);
  if (!method || !enabled.includes(method)) throw new ExpenseInputError("INVALID_METHOD", "Ese método de pago no está activo en este hogar");
  return method;
}

/** Sin método en la petición: `CASH` si el hogar lo tiene activo; si no, el primero que tenga. */
export function defaultMethod(enabled: readonly SettlementMethod[]): SettlementMethod {
  return enabled.includes(DEFAULT_SETTLEMENT_METHOD) ? DEFAULT_SETTLEMENT_METHOD : (enabled[0] ?? DEFAULT_SETTLEMENT_METHOD);
}

// ---------------------------------------------------------------------------------------
// Avisos (apartado 8.4) y eventos (apartado 9)

type NoticeRow = Pick<SettlementRow, "amountCents" | "currency" | "expenseDescription">;

/** Parámetros de un aviso: el nombre se guarda por identificador de miembro y el importe ya formateado. */
function noticeParams(ctx: HouseholdContext, memberId: string, row: NoticeRow) {
  return {
    name: { member: memberId },
    amount: formatMoney(row.amountCents, row.currency, ctx.household.locale),
    ...(row.expenseDescription === null ? {} : { expense: noticeDescription(row.expenseDescription) }),
  };
}

/** El texto dice qué gasto se paga, si lo hay (RF-GAS-79 CA6). */
const bodyOf = (row: NoticeRow) => (row.expenseDescription === null ? "body" : "bodyForExpense");

/**
 * «{nombre} dice que te ha pagado {importe}», al receptor. Quien actúa nunca se avisa a sí
 * mismo. Al editar una pendiente (`edited`), «Pago corregido» con el importe nuevo: el
 * receptor no debe confirmar un importe que no ha visto (RF-GAS-39 CA4). Cada versión lleva
 * su propia clave de deduplicación (`…:requested:<updatedAt>`); la del alta sigue siendo
 * `…:requested`.
 *
 * Una propuesta de fogarr al saldar cuentas (`CLOSING`, RF-GAS-42) no la ha declarado nadie: al
 * cambiarla se dice eso, sin «dice que te ha pagado», a las dos partes salvo a quien la cambia.
 */
async function notifyRequested(ctx: HouseholdContext, tx: TenantDb, row: SettlementRow, edited = false): Promise<void> {
  if (row.origin === "CLOSING") return notifyProposalChanged(ctx, tx, row);
  if (row.toMemberId === ctx.member.id) return;
  const key = edited ? "settlementUpdated" : "settlementRequested";
  await notify(
    ctx,
    {
      type: "expenses.settlement.requested",
      recipients: [row.toMemberId],
      titleKey: `expenses.notifications.${key}.title`,
      bodyKey: `expenses.notifications.${key}.${bodyOf(row)}`,
      params: noticeParams(ctx, row.fromMemberId, row),
      ref: settlementRef(row.id),
      dedupeKey: edited ? `expenses.settlement:${row.id}:requested:${row.updatedAt.toISOString()}` : `expenses.settlement:${row.id}:requested`,
    },
    { tx },
  );
}

async function notifyProposalChanged(ctx: HouseholdContext, tx: TenantDb, row: SettlementRow): Promise<void> {
  const recipients = [row.fromMemberId, row.toMemberId].filter((memberId) => memberId !== ctx.member.id);
  await notify(
    ctx,
    {
      type: "expenses.settlement.proposed",
      recipients,
      titleKey: "expenses.notifications.settlementProposalUpdated.title",
      bodyKey: "expenses.notifications.settlementProposalUpdated.body",
      params: { ...summaryParams(row), amount: formatMoney(row.amountCents, row.currency, ctx.household.locale) },
      ref: settlementRef(row.id),
      dedupeKey: `expenses.settlement:${row.id}:proposed:${row.updatedAt.toISOString()}`,
    },
    { tx },
  );
}

/**
 * «{nombre} ha confirmado / ha rechazado tu pago de {importe}», al deudor; {nombre} es quien resuelve. Al
 * rechazar una propuesta de fogarr (`CLOSING`) no se dice «tu pago»: quizá no ha pagado nada, y sigue debiéndolo.
 */
async function notifyResolved(ctx: HouseholdContext, tx: TenantDb, row: SettlementRow, outcome: "confirmed" | "rejected"): Promise<void> {
  if (row.fromMemberId === ctx.member.id) return;
  const key = outcome === "confirmed" ? "settlementConfirmed" : row.origin === "CLOSING" ? "settlementProposalRejected" : "settlementRejected";
  await notify(
    ctx,
    {
      type: `expenses.settlement.${outcome}`,
      recipients: [row.fromMemberId],
      titleKey: `expenses.notifications.${key}.title`,
      bodyKey: `expenses.notifications.${key}.${bodyOf(row)}`,
      // El motivo del rechazo no viaja en el aviso.
      params: noticeParams(ctx, ctx.member.id, row),
      ref: settlementRef(row.id),
      dedupeKey: `expenses.settlement:${row.id}:${outcome}`,
    },
    { tx },
  );
}

const summaryParams = (row: { fromMemberId: string; toMemberId: string }) => ({ from: { member: row.fromMemberId }, to: { member: row.toMemberId } });

// ---------------------------------------------------------------------------------------
// Idempotencia del alta y control de versión (RF-GAS-37 CA6, RF-GAS-38 CA5, RF-GAS-39 CA4)

/**
 * ¿Es la misma alta que ya se guardó? Se compara lo que la petición dice de forma explícita,
 * como en los gastos (RF-GAS-01 CA6): lo que dejó al valor por defecto (deudor, fecha,
 * método) no cuenta, porque el valor por defecto puede cambiar entre el primer envío y el
 * reenvío. El estado no cuenta: un reintento devuelve la liquidación tal como esté ahora
 * (confirmada, rechazada…), pero si se editó y su contenido ya no coincide, es un conflicto.
 */
function sameCreation(existing: SettlementRow, input: SettlementCreateInput): boolean {
  if (existing.toMemberId !== input.toMemberId || existing.amountCents !== input.amountCents) return false;
  if (input.fromMemberId !== undefined && existing.fromMemberId !== input.fromMemberId) return false;
  if (input.date !== undefined && existing.date !== input.date) return false;
  if (input.method !== undefined && existing.method !== input.method) return false;
  if (input.expenseId !== undefined && existing.expenseId !== input.expenseId) return false;
  if (input.note !== undefined && existing.note !== (input.note?.trim() || null)) return false;
  return true;
}

const idReused = () => new ConflictError("Ya existe una liquidación con ese identificador y otro contenido", { reason: "settlement-id-reused" });

/**
 * Si el cliente dice qué versión vio (`expectedUpdatedAt`) y la liquidación ha cambiado desde
 * entonces, 409 `SETTLEMENT_CONFLICT` con la versión actual. Un valor que no es una fecha
 * nunca coincide.
 */
function assertVersion(row: SettlementRow, expectedUpdatedAt: string | undefined): void {
  if (expectedUpdatedAt === undefined) return;
  if (new Date(expectedUpdatedAt).getTime() !== row.updatedAt.getTime()) {
    throw new PolicyError("SETTLEMENT_CONFLICT", "La liquidación ha cambiado desde que se cargó", { updatedAt: instantFromDb(row.updatedAt) });
  }
}

async function reload(ctx: HouseholdContext, tx: TenantDb, id: string, members: ReadonlyMap<string, HouseholdMember>): Promise<Settlement> {
  const row = await findSettlement(tx, id);
  if (!row) throw new Error("La liquidación recién escrita no aparece");
  return toSettlement(ctx, row, members);
}

// ---------------------------------------------------------------------------------------
// Escrituras

/**
 * Declara un pago (RF-GAS-37, RF-GAS-41). `fromMemberId` por defecto es quien llama; un pago
 * entre otros dos miembros exige `expenses.settlement.manage`. Nace `PENDING` y no mueve el
 * saldo, salvo que lo registre el receptor («Me han pagado») o un administrador en nombre de
 * un receptor que no puede actuar: entonces nace `CONFIRMED` y publica su asiento.
 *
 * Con `id` de cliente (CA6), reenviar la misma alta devuelve la liquidación ya guardada sin
 * escribir nada más (ni otra fila, ni otro asiento, ni otro aviso): un reintento de «Me han
 * pagado» tras perder la respuesta no descuenta el pago dos veces. Un `id` ya usado para
 * otra cosa, 409 `CONFLICT`.
 */
export async function createSettlement(ctx: HouseholdContext, input: SettlementCreateInput): Promise<Settlement> {
  requirePermission(ctx, "expenses.settlement.create");
  if (input.id !== undefined && !isClientId(input.id)) throw new ExpenseInputError("INVALID_ID", "El identificador de cliente no es un cuid2");
  const fromMemberId = input.fromMemberId ?? ctx.member.id;
  const toMemberId = input.toMemberId;
  if (fromMemberId === toMemberId) throw new ExpenseInputError("SETTLEMENT_SELF", "No se puede saldar con uno mismo");
  const amountCents = validAmount(input.amountCents);
  const date = input.date === undefined ? todayIn(ctx.household.timezone, ctx.now) : validDate(ctx, input.date);
  const note = validText(input.note, "INVALID_NOTE");

  /** La liquidación que ya existe con ese `id` de cliente, si es la misma alta; si es otra cosa, 409. */
  const existingCreation = async (db: TenantDb): Promise<Settlement | null> => {
    if (input.id === undefined) return null;
    const row = await findSettlement(db, input.id);
    if (!row) return null;
    if (!sameCreation(row, input)) throw idReused();
    return toSettlement(ctx, row, await membersById(db));
  };

  try {
    return await ctx.db.transaction(async (tx) => {
      const repeated = await existingCreation(tx);
      return repeated ?? (await insertSettlement(ctx, tx, input, { fromMemberId, toMemberId, amountCents, date, note }));
    });
  } catch (error) {
    // Dos envíos simultáneos de la misma alta: el segundo choca con la clave primaria. Si es
    // la misma alta, se devuelve la que ganó; un `id` que ya usa otra cosa (u otro hogar, que
    // aquí no se ve) es un conflicto.
    if (!isUniqueViolation(error, "expenses_settlement_pkey")) throw error;
    const repeated = await existingCreation(ctx.db);
    if (repeated) return repeated;
    throw idReused();
  }
}

/** Escribe un alta ya validada: fila, evento, asiento si nace confirmada y aviso, en la transacción `tx`. */
async function insertSettlement(
  ctx: HouseholdContext,
  tx: TenantDb,
  input: SettlementCreateInput,
  { fromMemberId, toMemberId, amountCents, date, note }: { fromMemberId: string; toMemberId: string; amountCents: number; date: string; note: string | null },
): Promise<Settlement> {
  // El gasto, antes que el hogar: el orden de bloqueo de todo Gastos (`locks.ts`).
  if (input.expenseId !== undefined) await assertPaysExpense(tx, input.expenseId, { fromMemberId, toMemberId });
  const members = await membersById(tx);
  // Deudor y receptor son miembros de ESTE hogar, sigan en él o no (un ex miembro con saldo
  // pendiente se puede saldar). Un miembro de otro hogar no existe aquí.
  if (!members.has(fromMemberId) || !members.has(toMemberId)) throw new ExpenseInputError("SETTLEMENT_MEMBER_INVALID", "Quien paga y quien cobra deben ser miembros del hogar");
  const actor = actorOf(ctx);
  if (!canCreateSettlement(actor, { fromMemberId, toMemberId })) requirePermission(ctx, "expenses.settlement.manage");

  await consumeProposals(ctx, tx, { fromMemberId, toMemberId }, amountCents);
  const enabled = (await readSettings(ctx, tx)).settlementMethods;
  const method = input.method === undefined ? defaultMethod(enabled) : validMethod(input.method, enabled);
  const status = initialSettlementStatus(actor, { fromMemberId, toMemberId, receiver: partyOf(members, toMemberId) });
  const confirmed = status === "CONFIRMED";
  const id = input.id ?? createId();
  await tx
    .insertInto("expenses_settlement")
    .values({
      id,
      fromMemberId,
      toMemberId,
      amountCents,
      currency: ctx.household.currency,
      date,
      method,
      status,
      note,
      expenseId: input.expenseId ?? null,
      createdByMemberId: ctx.member.id,
      resolvedByMemberId: confirmed ? ctx.member.id : null,
      resolvedAt: confirmed ? ctx.now : null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .execute();
  const row = await findSettlement(tx, id);
  if (!row) throw new Error("La liquidación recién escrita no aparece");

  await emit(ctx, "expenses.settlement.requested", { settlementId: id, fromMemberId, toMemberId, amountCents }, { tx, ref: settlementRef(id), summaryParams: summaryParams(row) });
  if (confirmed) {
    await publishSettlementLedger(tx, row, "confirm", ctx.now);
    await emit(ctx, "expenses.settlement.confirmed", { settlementId: id }, { tx, ref: settlementRef(id), summaryParams: summaryParams(row), changes: { status: { from: null, to: "CONFIRMED" } } });
    await notifyResolved(ctx, tx, row, "confirmed");
  } else {
    await notifyRequested(ctx, tx, row);
  }
  if (confirmed) await rebalancePayment(tx, row, true, ctx.now);
  return toSettlement(ctx, row, members);
}

/**
 * ¿Encaja el pago con el gasto que dice pagar (RF-GAS-79 CA3)? Cobra quien lo pagó y paga quien responde de una parte.
 * Un gasto de otro hogar no existe aquí y da el mismo error. La fila queda bloqueada: nadie lo cambia entretanto.
 */
async function assertPaysExpense(tx: TenantDb, expenseId: string, pair: { fromMemberId: string; toMemberId: string }): Promise<void> {
  await tx.selectFrom("expenses_expense").select("id").where("id", "=", expenseId).forShare().execute();
  const expense = await findExpense(tx, expenseId);
  if (!expense || expense.paidByMemberId !== pair.toMemberId || !debtorsOf(expense).some((debtor) => debtor.memberId === pair.fromMemberId)) {
    throw new ExpenseInputError("SETTLEMENT_EXPENSE_INVALID", "Ese gasto no se puede pagar con este pago");
  }
}

/** Lo pagado de un gasto, por miembro, con los pagos enlazados (RF-GAS-79 CA2). */
export async function paymentsOfExpense(db: TenantDb, expense: PayableExpense & { id: string }): Promise<ExpensePayment[]> {
  const linked = await db.selectFrom("expenses_settlement").select(["fromMemberId", "toMemberId", "amountCents", "status"]).where("expenseId", "=", expense.id).where("status", "in", ["PENDING", "CONFIRMED"]).execute();
  return expensePayments(expense, linked);
}

/**
 * Un pago declarado salda primero lo que fogarr propuso a esa misma pareja al saldar cuentas (RF-GAS-42
 * CA6): las propuestas que cubre enteras se cancelan y la última, si solo la cubre en parte, baja su importe. Sin
 * esto la deuda se descontaría dos veces y acabaría invertida. No se avisa por cada una: el pago ya avisa, y queda en
 * la actividad. Si después se rechaza o se cancela el pago, no reviven: la deuda vuelve al plan.
 *
 * La fila del hogar va antes de mirar: si se está cerrando ahora mismo, se espera a sus propuestas.
 */
async function consumeProposals(ctx: HouseholdContext, tx: TenantDb, pair: { fromMemberId: string; toMemberId: string }, paidCents: number): Promise<void> {
  if (paidCents <= 0) return;
  await tx.selectFrom("core_household").select("id").forKeyShare().execute();
  const proposals = await tx
    .selectFrom("expenses_settlement")
    .select(["id", "amountCents"])
    .where("origin", "=", "CLOSING")
    .where("status", "=", "PENDING")
    .where("fromMemberId", "=", pair.fromMemberId)
    .where("toMemberId", "=", pair.toMemberId)
    .orderBy("createdAt")
    .orderBy("id")
    .forUpdate()
    .execute();
  let left = paidCents;
  for (const { id, amountCents } of proposals) {
    if (left <= 0) break;
    const covered = left >= amountCents;
    const set = covered ? { status: "CANCELLED" as const, resolvedByMemberId: ctx.member.id, resolvedAt: ctx.now } : { amountCents: amountCents - left };
    await tx.updateTable("expenses_settlement").set({ ...set, updatedAt: ctx.now }).where("id", "=", id).execute();
    await cancelSettlementEmail(tx, id);
    const options = { tx, ref: settlementRef(id), summaryParams: summaryParams(pair) };
    if (covered) await emit(ctx, "expenses.settlement.cancelled", { settlementId: id }, { ...options, changes: { status: { from: "PENDING", to: "CANCELLED" } } });
    else await emit(ctx, "expenses.settlement.updated", { settlementId: id }, { ...options, changes: { amountCents: { from: amountCents, to: amountCents - left } } });
    left -= amountCents;
  }
}

/**
 * Edita una pendiente (RF-GAS-39): importe, fecha, método y nota. Pueden el deudor, quien la
 * registró y quien tenga `expenses.settlement.manage`; el receptor no la edita. Resuelta ya,
 * 409 `SETTLEMENT_NOT_PENDING`; cambiada desde la versión que el cliente vio, 409
 * `SETTLEMENT_CONFLICT` (CA4). Si algo cambia, el receptor recibe otro aviso con el importe
 * vigente (CA4): no debe confirmar un importe que no ha visto.
 */
export async function updateSettlement(ctx: HouseholdContext, input: SettlementUpdateInput & { settlementId: string }): Promise<Settlement> {
  requirePermission(ctx, "expenses.settlement.create");
  return ctx.db.transaction(async (tx) => {
    const row = await lockSettlement(tx, input.settlementId);
    if (!row) throw new NotFoundError("Liquidación no encontrada");
    const members = await membersById(tx);
    assertAllowed(ctx, row, members, "PENDING", "update");
    if (row.status !== "PENDING") throw notPending();
    assertVersion(row, input.expectedUpdatedAt);

    const amountCents = input.amountCents === undefined ? row.amountCents : validAmount(input.amountCents);
    const date = input.date === undefined || input.date === row.date ? row.date : validDate(ctx, input.date);
    const method = input.method === undefined || input.method === row.method ? row.method : validMethod(input.method, (await readSettings(ctx, tx)).settlementMethods);
    const note = input.note === undefined ? row.note : validText(input.note, "INVALID_NOTE");

    const changes: ActivityChanges = {};
    const track = (field: string, from: unknown, to: unknown) => {
      if (from !== to) changes[field] = { from, to };
    };
    track("amountCents", row.amountCents, amountCents);
    track("date", row.date, date);
    track("method", row.method, method);
    track("note", row.note, note);
    if (Object.keys(changes).length === 0) return toSettlement(ctx, row, members);

    const updated = await tx
      .updateTable("expenses_settlement")
      .set({ amountCents, date, method, note, updatedAt: ctx.now })
      .where("id", "=", row.id)
      .where("status", "=", "PENDING")
      .executeTakeFirst();
    if (updated.numUpdatedRows === 0n) throw notPending();
    await cancelSettlementEmail(tx, row.id);
    // Lo que sube un pago declarado también salda lo propuesto. Subir una propuesta no toca las demás: dos
    // personas cambiando una cada una podrían esperarse mutuamente.
    if (row.origin === "DECLARED") await consumeProposals(ctx, tx, row, amountCents - row.amountCents);
    await emit(ctx, "expenses.settlement.updated", { settlementId: row.id }, { tx, ref: settlementRef(row.id), summaryParams: summaryParams(row), changes });
    const fresh = await findSettlement(tx, row.id);
    if (!fresh) throw new Error("La liquidación recién escrita no aparece");
    await notifyRequested(ctx, tx, fresh, true);
    // Bajar un pago por confirmar deja sin declarar parte de lo que se debe.
    if (amountCents < row.amountCents) await rebalancePayment(tx, fresh, false, ctx.now);
    return toSettlement(ctx, fresh, members);
  });
}

const notPending = () => new PolicyError("SETTLEMENT_NOT_PENDING", "La liquidación ya está resuelta");

type Action = keyof SettlementCapabilities;

/**
 * ¿Puede quien llama hacer `action` sobre esta liquidación? Se evalúa como si estuviera en
 * el estado del que parte la acción: así «no eres quien puede» responde 403 y «ya está
 * resuelta» responde 409, sin mezclarse.
 */
function assertAllowed(ctx: HouseholdContext, row: SettlementRow, members: ReadonlyMap<string, HouseholdMember>, from: SettlementStatus, action: Action): void {
  const rule = settlementCapabilities(actorOf(ctx), { ...row, status: from, receiver: partyOf(members, row.toMemberId) });
  if (!rule[action]) throw new ForbiddenError("Sin permiso sobre esta liquidación", { action });
}

/**
 * Cambia de estado con una actualización CONDICIONAL (`WHERE status = <origen>`): de dos
 * transiciones simultáneas, una gana y la otra no actualiza ninguna fila (RF-GAS-38 CA2).
 */
async function transition(
  ctx: HouseholdContext,
  settlementId: string,
  options: {
    permission: string;
    action: Action;
    from: "PENDING" | "CONFIRMED";
    to: SettlementStatus;
    event: "expenses.settlement.confirmed" | "expenses.settlement.rejected" | "expenses.settlement.cancelled" | "expenses.settlement.voided";
    rejectionReason?: string | null;
    /** Versión que el cliente vio; solo se compara si la liquidación sigue en el estado de partida. */
    expectedUpdatedAt?: string | undefined;
    conflict: () => PolicyError;
    effect?: (tx: TenantDb, row: SettlementRow) => Promise<void>;
  },
): Promise<Settlement> {
  requirePermission(ctx, options.permission);
  return ctx.db.transaction(async (tx) => {
    const row = await lockSettlement(tx, settlementId);
    if (!row) throw new NotFoundError("Liquidación no encontrada");
    const members = await membersById(tx);
    assertAllowed(ctx, row, members, options.from, options.action);
    // Ya resuelta, manda «ya no está pendiente» (lo responde la actualización condicional);
    // si sigue pendiente pero ha cambiado desde lo que vio el cliente, conflicto de versión.
    if (row.status === options.from) assertVersion(row, options.expectedUpdatedAt);

    const updated = await tx
      .updateTable("expenses_settlement")
      .set({
        status: options.to,
        resolvedByMemberId: ctx.member.id,
        resolvedAt: ctx.now,
        updatedAt: ctx.now,
        ...(options.rejectionReason === undefined ? {} : { rejectionReason: options.rejectionReason }),
      })
      .where("id", "=", row.id)
      .where("status", "=", options.from)
      .executeTakeFirst();
    if (updated.numUpdatedRows === 0n) throw options.conflict();

    const changes: ActivityChanges = { status: { from: options.from, to: options.to } };
    if (options.rejectionReason) changes["rejectionReason"] = { from: null, to: options.rejectionReason };
    // Lo que se avisó del estado anterior ya no es verdad.
    await cancelSettlementEmail(tx, row.id);
    await options.effect?.(tx, row);
    await emit(ctx, options.event, { settlementId: row.id }, { tx, ref: settlementRef(row.id), summaryParams: summaryParams(row), changes });
    await rebalancePayment(tx, row, options.to === "CONFIRMED" || options.to === "VOIDED", ctx.now);
    return reload(ctx, tx, row.id, members);
  });
}

/**
 * Confirma una pendiente (RF-GAS-38): solo el receptor, o un administrador si el receptor no
 * tiene cuenta o ya no está en el hogar (RF-GAS-41). Publica el asiento: deudor `+importe`,
 * receptor `−importe`. Con `expectedUpdatedAt`, solo si es la versión que el receptor vio
 * (CA5): no se confirma un importe que ha cambiado mientras tanto.
 */
export function confirmSettlement(ctx: HouseholdContext, input: SettlementConfirmInput & { settlementId: string }): Promise<Settlement> {
  return transition(ctx, input.settlementId, {
    permission: "expenses.settlement.confirm",
    action: "confirm",
    from: "PENDING",
    to: "CONFIRMED",
    event: "expenses.settlement.confirmed",
    expectedUpdatedAt: input.expectedUpdatedAt,
    conflict: notPending,
    effect: async (tx, row) => {
      await publishSettlementLedger(tx, row, "confirm", ctx.now);
      await notifyResolved(ctx, tx, row, "confirmed");
    },
  });
}

/** Rechaza una pendiente, con un motivo opcional, y avisa al deudor (RF-GAS-38 CA3). No mueve el saldo. */
export function rejectSettlement(ctx: HouseholdContext, input: SettlementRejectInput & { settlementId: string }): Promise<Settlement> {
  const rejectionReason = validText(input.reason, "INVALID_REASON");
  return transition(ctx, input.settlementId, {
    permission: "expenses.settlement.confirm",
    action: "reject",
    from: "PENDING",
    to: "REJECTED",
    event: "expenses.settlement.rejected",
    rejectionReason,
    expectedUpdatedAt: input.expectedUpdatedAt,
    conflict: notPending,
    effect: (tx, row) => notifyResolved(ctx, tx, row, "rejected"),
  });
}

/** Cancela una pendiente (RF-GAS-39): el deudor, quien la registró o un administrador. */
export function cancelSettlement(ctx: HouseholdContext, input: { settlementId: string }): Promise<Settlement> {
  return transition(ctx, input.settlementId, {
    permission: "expenses.settlement.create",
    action: "cancel",
    from: "PENDING",
    to: "CANCELLED",
    event: "expenses.settlement.cancelled",
    conflict: notPending,
  });
}

/**
 * Anula una confirmada (RF-GAS-40): el receptor o un administrador. No borra nada: publica
 * el asiento inverso `settlement:<id>:void` y los saldos vuelven a ser los de antes de
 * confirmar; los dos asientos quedan en el libro.
 */
export function voidSettlement(ctx: HouseholdContext, input: { settlementId: string }): Promise<Settlement> {
  return transition(ctx, input.settlementId, {
    permission: "expenses.settlement.confirm",
    action: "void",
    from: "CONFIRMED",
    to: "VOIDED",
    event: "expenses.settlement.voided",
    conflict: () => new PolicyError("SETTLEMENT_NOT_CONFIRMED", "Solo se puede anular una liquidación confirmada"),
    effect: (tx, row) => publishSettlementLedger(tx, row, "void", ctx.now),
  });
}

/** Resolutor de la entidad `settlement`: «deudor → receptor» y la fecha del pago. */
export async function findSettlementsByIds(db: TenantDb, ids: string[]) {
  if (ids.length === 0) return [];
  const [rows, members] = await Promise.all([db.selectFrom("expenses_settlement").select(["id", "fromMemberId", "toMemberId", "date"]).where("id", "in", ids).execute(), membersById(db)]);
  return rows.map((row) => ({ id: row.id, title: `${members.get(row.fromMemberId)?.displayName ?? "—"} → ${members.get(row.toMemberId)?.displayName ?? "—"}`, subtitle: row.date }));
}
