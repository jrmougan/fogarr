import type {
  Page,
  Reminder,
  ReminderClosed,
  ReminderCompleteInput,
  ReminderCreateInput,
  ReminderListInput,
  ReminderRemoveOutput,
  ReminderSnoozeInput,
  ReminderUpdateInput,
} from "@fogarr/core/contract";
import { DEFAULT_PAGE_LIMIT } from "@fogarr/core/contract";
import {
  ConflictError,
  ForbiddenError,
  isReminderOverdue,
  isValidCompletionDate,
  MANUAL_REMINDER_KIND,
  MODULE_IDS,
  NotFoundError,
  PolicyError,
  reminderDueOn,
  REMINDER_NOTICE_TIME,
  roleAtLeast,
  ValidationError,
} from "@fogarr/core/kernel";
import { addToPlainDate, isPlainDate, startOfDayUtc, todayIn, zonedInstant } from "@fogarr/core/lib/dates";
import { instantFromDb, keysetPage, type TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { readableDocumentIds, readableDocumentsAmong } from "@/core/document-access";
import { pathOf } from "@/core/notifications";
import { requirePermission } from "@/core/permissions";
import { assertFuture, type PortOptions } from "./port";
import {
  applyFields,
  assertFields,
  baseQuery,
  closeReminder,
  defaultLeadTimes,
  dueOf,
  insertReminder,
  lockReminder,
  lockSeries,
  pendingOfSeries,
  resolveDue,
  snoozeReminderRecord,
  withAssignees,
  type ReminderRecord,
} from "./store";

// Recordatorios para las personas (docs/spec/01-nucleo.md, apartado 3.9). Los de un módulo se
// ven, se completan, se omiten y se posponen como los demás, pero se editan desde su entidad.
// Los de un módulo inactivo en el hogar, o al que el miembro no tiene acceso, no existen.

export interface ReminderTextOptions {
  /** Traduce una clave i18n al idioma de la petición. */
  translate: (key: string, params?: Record<string, string | number>) => string;
}

const hiddenModulesOf = (ctx: HouseholdContext) => MODULE_IDS.filter((moduleId) => !ctx.canAccessModule(moduleId));

/** ÚNICO filtro de visibilidad de las lecturas. */
export function visible(ctx: HouseholdContext, db: TenantDb = ctx.db) {
  let query = baseQuery(db).where("status", "<>", "CANCELLED");
  const hidden = hiddenModulesOf(ctx);
  if (hidden.length > 0) query = query.where((eb) => eb.or([eb("refModule", "is", null), eb("refModule", "not in", hidden)]));
  // El de un documento, solo para quien puede leerlo (RF-NUC-75 d).
  return query.where((eb) =>
    eb.or([eb("refModule", "is", null), eb("refModule", "<>", "core"), eb("refType", "<>", "document"), eb("refId", "in", readableDocumentIds(db, ctx))]),
  );
}

const isDocumentReminder = (record: ReminderRecord) => record.ref?.moduleId === "core" && record.ref.entityType === "document";

const isVisible = (ctx: HouseholdContext, record: ReminderRecord) =>
  record.status !== "CANCELLED" && (record.ref === null || record.ref.moduleId === "core" || ctx.canAccessModule(record.ref.moduleId));

/** Por debajo de ADMIN, solo los propios o asignados (RF-NUC-84 y apartado 7 de la especificación). */
const ownsOrManages = (ctx: HouseholdContext, record: ReminderRecord) =>
  roleAtLeast(ctx.member.role, "ADMIN") || record.createdByMemberId === ctx.member.id || record.assigneeMemberIds.includes(ctx.member.id);

const isManual = (record: ReminderRecord) => record.kind === MANUAL_REMINDER_KIND;

export function toReminder(ctx: HouseholdContext, record: ReminderRecord, { translate }: ReminderTextOptions): Reminder {
  const due = dueOf(record);
  const { timezone } = ctx.household;
  const pending = record.status === "PENDING";
  const mine = isManual(record) && ownsOrManages(ctx, record);
  return {
    id: record.id,
    ref: record.ref,
    path: pathOf(ctx.householdId, record.ref),
    kind: record.kind,
    title: record.titleKey === null ? (record.title ?? "") : translate(record.titleKey, record.titleParams),
    notes: record.notes,
    dueDate: record.dueDate,
    dueAt: instantFromDb(record.dueAt),
    dueOn: reminderDueOn(due, timezone),
    recurrence: record.recurrence && { ...record.recurrence, until: record.recurrence.until ?? null },
    leadTimes: record.leadTimes,
    status: record.status,
    overdue: pending && isReminderOverdue(due, timezone, ctx.now),
    snoozedUntil: pending && record.snoozedUntil && record.snoozedUntil > ctx.now ? record.snoozedUntil.toISOString() : null,
    assigneeMemberIds: record.assigneeMemberIds,
    createdByMemberId: record.createdByMemberId,
    completedAt: instantFromDb(record.completedAt),
    completedByMemberId: record.completedByMemberId,
    completedOn: record.completedOn,
    canUpdate: pending && mine && ctx.can("core.reminder.update"),
    canDelete: mine && ctx.can("core.reminder.delete"),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

const CURSOR = /^(-?\d{1,16})_([A-Za-z0-9]{1,64})$/;

/**
 * `contract.core.reminders.list`. Con el hogar archivado están en pausa: no aparecen
 * (RF-NUC-86). Los pendientes salen por vencimiento, que son dos columnas (día o instante) y
 * se ordenan juntas en la zona del hogar: se leen todos (decenas) y la página se corta aquí.
 */
export async function listReminders(ctx: HouseholdContext, input: ReminderListInput, options: ReminderTextOptions): Promise<Page<Reminder>> {
  requirePermission(ctx, "core.calendar.read");
  if (ctx.household.status === "ARCHIVED") return { items: [], nextCursor: null };
  const { timezone } = ctx.household;
  const status = input.status ?? "PENDING";

  let query = visible(ctx).where("status", "in", status === "CLOSED" ? ["DONE", "SKIPPED"] : [status]);
  const { from, to, refModule, refType, refId, assignee } = input;
  if (from !== undefined) query = query.where((eb) => eb.or([eb("dueDate", ">=", from), eb("dueAt", ">=", startOfDayUtc(from, timezone))]));
  if (to !== undefined) query = query.where((eb) => eb.or([eb("dueDate", "<=", to), eb("dueAt", "<", startOfDayUtc(addToPlainDate(to, { days: 1 }), timezone))]));
  if (refModule !== undefined) query = query.where("refModule", "=", refModule);
  if (refType !== undefined) query = query.where("refType", "=", refType);
  if (refId !== undefined) query = query.where("refId", "=", refId);
  if (assignee !== undefined) query = query.where("id", "in", (eb) => eb.selectFrom("core_reminder_assignee").select("reminderId").where("memberId", "=", assignee));

  const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
  if (status !== "PENDING") {
    const rows = await keysetPage(query, {
      table: "core_reminder",
      orderBy: [
        // Cerrado implica `completedAt` (restricción de la tabla).
        { column: "completedAt", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      query: input,
    }).execute();
    const page = await withAssignees(ctx.db, rows.slice(0, limit));
    return { items: page.map((record) => toReminder(ctx, record, options)), nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
  }

  const rows = await query.execute();
  const sorted = rows
    .map((row) => ({ row, at: (row.dueAt ?? startOfDayUtc(row.dueDate as string, timezone)).getTime() }))
    .sort((a, b) => a.at - b.at || (a.row.id < b.row.id ? -1 : 1));
  let rest = sorted;
  if (input.cursor !== undefined) {
    const match = CURSOR.exec(input.cursor);
    if (!match) throw new ValidationError("Cursor no válido", { field: "cursor" });
    const at = Number(match[1]);
    const id = match[2] as string;
    rest = sorted.filter((item) => item.at > at || (item.at === at && item.row.id > id));
  }
  const page = rest.slice(0, limit);
  const last = page.at(-1);
  const records = await withAssignees(ctx.db, page.map((item) => item.row));
  return { items: records.map((record) => toReminder(ctx, record, options)), nextCursor: rest.length > limit && last ? `${last.at}_${last.row.id}` : null };
}

/** `contract.core.reminders.get`. Como en la lista, con el hogar archivado no hay ninguno. */
export async function getReminder(ctx: HouseholdContext, reminderId: string, options: ReminderTextOptions): Promise<Reminder> {
  requirePermission(ctx, "core.calendar.read");
  const row = ctx.household.status === "ARCHIVED" ? undefined : await visible(ctx).where("id", "=", reminderId).executeTakeFirst();
  const [record] = row ? await withAssignees(ctx.db, [row]) : [];
  if (!record) throw notFound();
  return toReminder(ctx, record, options);
}

const notFound = () => new NotFoundError("Recordatorio no encontrado");
const notPending = () => new PolicyError("REMINDER_NOT_PENDING", "El recordatorio ya no está pendiente");

/** Bloquea uno que el miembro ve; si no existe, es de otro hogar o está cancelado, 404. */
async function lockVisible(ctx: HouseholdContext, tx: TenantDb, reminderId: string): Promise<ReminderRecord> {
  const record = await lockReminder(tx, { id: reminderId });
  if (!record || !isVisible(ctx, record)) throw notFound();
  if (record.ref && isDocumentReminder(record) && (await readableDocumentsAmong(tx, ctx, [record.ref.entityId])).size === 0) throw notFound();
  return record;
}

/** Bloquea uno manual que el miembro puede cambiar con `permission`. */
async function lockManual(ctx: HouseholdContext, tx: TenantDb, reminderId: string, permission: string): Promise<ReminderRecord> {
  const record = await lockVisible(ctx, tx, reminderId);
  if (!isManual(record)) throw new PolicyError("REMINDER_NOT_MANUAL", "Este recordatorio se gestiona desde su módulo");
  if (!ownsOrManages(ctx, record)) throw new ForbiddenError("Solo puedes cambiar los recordatorios tuyos o asignados a ti", { permission });
  return record;
}

const optionalInstant = (value: string | undefined) => (value === undefined ? undefined : new Date(value));

/**
 * Crea un recordatorio manual (RF-NUC-84). Con `options.id` (el que MCP deriva de su
 * `idempotencyKey`), repetir el alta devuelve el que ya se creó en vez de otro igual.
 */
export async function createReminder(ctx: HouseholdContext, input: ReminderCreateInput, options: ReminderTextOptions & { id?: string | undefined }): Promise<Reminder> {
  requirePermission(ctx, "core.reminder.create");
  const context = { timeZone: ctx.household.timezone, now: ctx.now };
  const record = await ctx.db.transaction(async (tx) => {
    if (options.id !== undefined) {
      const existing = await lockReminder(tx, { id: options.id });
      if (existing) {
        if (existing.createdByMemberId !== ctx.member.id || existing.title !== input.title) throw new ConflictError("Ese identificador ya está en uso");
        return existing;
      }
    }
    const fields = {
      heading: { title: input.title },
      notes: input.notes || null,
      due: resolveDue({ dueDate: input.dueDate, dueAt: optionalInstant(input.dueAt) }),
      recurrence: input.recurrence ?? null,
      leadTimes: input.leadTimes ?? defaultLeadTimes(),
      assigneeMemberIds: input.assigneeMemberIds ?? [],
    };
    await assertFields(tx, fields, context.timeZone);
    return insertReminder(tx, fields, { kind: MANUAL_REMINDER_KIND, ref: null, dedupeKey: null, createdByMemberId: ctx.member.id }, context, options.id);
  });
  return toReminder(ctx, record, options);
}

/** Edita uno manual y pendiente. Lo que no llega no cambia. */
export async function updateReminder(ctx: HouseholdContext, input: ReminderUpdateInput & { reminderId: string }, options: ReminderTextOptions): Promise<Reminder> {
  requirePermission(ctx, "core.reminder.update");
  const context = { timeZone: ctx.household.timezone, now: ctx.now };
  const record = await ctx.db.transaction(async (tx) => {
    const current = await lockManual(ctx, tx, input.reminderId, "core.reminder.update");
    if (current.status !== "PENDING") throw notPending();
    const fields = {
      heading: { title: input.title ?? current.title ?? "" },
      notes: input.notes === undefined ? current.notes : input.notes || null,
      due: input.dueDate === undefined && input.dueAt === undefined ? dueOf(current) : resolveDue({ dueDate: input.dueDate, dueAt: optionalInstant(input.dueAt) }),
      recurrence: input.recurrence === undefined ? current.recurrence : input.recurrence,
      leadTimes: input.leadTimes ?? current.leadTimes,
      assigneeMemberIds: input.assigneeMemberIds ?? current.assigneeMemberIds,
    };
    await assertFields(tx, fields, context.timeZone);
    return applyFields(tx, current, fields, context);
  });
  return toReminder(ctx, record, options);
}

/** Borra uno manual, pendiente o no. Si se repite, al borrar el pendiente la serie termina. */
export async function removeReminder(ctx: HouseholdContext, reminderId: string): Promise<ReminderRemoveOutput> {
  requirePermission(ctx, "core.reminder.delete");
  await ctx.db.transaction(async (tx) => {
    const current = await lockManual(ctx, tx, reminderId, "core.reminder.delete");
    await tx.deleteFrom("core_reminder").where("id", "=", current.id).execute();
  });
  return { id: reminderId, removed: true };
}

/**
 * Completa un recordatorio (RF-NUC-83). Es de INTENCIÓN: completar uno ya hecho devuelve lo
 * mismo, sin crear otro siguiente. `completedOn` es el día en que se hizo (por defecto, hoy
 * en la zona del hogar); «mañana», que solo puede venir de un dispositivo en otra zona, es hoy.
 */
export async function complete(
  ctx: HouseholdContext,
  reminderId: string,
  options: PortOptions & { completedOn?: string | undefined } = {},
): Promise<{ reminder: ReminderRecord; next: ReminderRecord | null }> {
  requirePermission(ctx, "core.reminder.complete");
  const { timezone } = ctx.household;
  const today = todayIn(timezone, ctx.now);
  const { completedOn = today } = options;
  if (!isValidCompletionDate(completedOn, today)) throw new ValidationError("No se puede dar por hecho en una fecha futura", { field: "completedOn" });
  return (options.tx ?? ctx.db).transaction(async (tx) => {
    await lockSeries(tx);
    const current = await lockVisible(ctx, tx, reminderId);
    if (current.status === "DONE") return { reminder: current, next: await pendingOfSeries(tx, current.seriesId) };
    if (current.status !== "PENDING") throw notPending();
    return closeReminder(sourceOf(ctx, tx), current, { kind: "complete", on: completedOn > today ? today : completedOn }, timezone);
  });
}

const sourceOf = (ctx: HouseholdContext, db: TenantDb) => ({ householdId: ctx.householdId, db, now: ctx.now, actor: { kind: ctx.actor.kind, memberId: ctx.member.id } });

/** Omite la ocurrencia: queda en el historial y, si se repite, se crea la siguiente. */
export async function skip(ctx: HouseholdContext, reminderId: string, options: PortOptions = {}): Promise<{ reminder: ReminderRecord; next: ReminderRecord | null }> {
  requirePermission(ctx, "core.reminder.complete");
  const { timezone } = ctx.household;
  return (options.tx ?? ctx.db).transaction(async (tx) => {
    await lockSeries(tx);
    const current = await lockVisible(ctx, tx, reminderId);
    if (current.status !== "PENDING") throw notPending();
    return closeReminder(sourceOf(ctx, tx), current, { kind: "skip", on: todayIn(timezone, ctx.now) }, timezone);
  });
}

/** Pospone los avisos: ninguno hasta `until`, y ese día uno. No cambia el vencimiento. */
export async function snooze(ctx: HouseholdContext, reminderId: string, until: Date, options: PortOptions = {}): Promise<ReminderRecord> {
  requirePermission(ctx, "core.reminder.complete");
  assertFuture(until, ctx.now);
  return (options.tx ?? ctx.db).transaction(async (tx) => {
    const current = await lockVisible(ctx, tx, reminderId);
    if (current.status !== "PENDING") throw notPending();
    return snoozeReminderRecord(tx, current, until, ctx.now);
  });
}

type Closed = { reminder: ReminderRecord; next: ReminderRecord | null };
const toClosed = (ctx: HouseholdContext, { reminder, next }: Closed, options: ReminderTextOptions): ReminderClosed => ({
  reminder: toReminder(ctx, reminder, options),
  next: next && toReminder(ctx, next, options),
});

export async function completeReminder(ctx: HouseholdContext, input: ReminderCompleteInput & { reminderId: string }, options: ReminderTextOptions): Promise<ReminderClosed> {
  return toClosed(ctx, await complete(ctx, input.reminderId, { completedOn: input.completedOn }), options);
}

export async function skipReminder(ctx: HouseholdContext, reminderId: string, options: ReminderTextOptions): Promise<ReminderClosed> {
  return toClosed(ctx, await skip(ctx, reminderId), options);
}

export async function snoozeReminder(ctx: HouseholdContext, input: ReminderSnoozeInput & { reminderId: string }, options: ReminderTextOptions): Promise<Reminder> {
  const until = isPlainDate(input.until) ? zonedInstant(input.until, REMINDER_NOTICE_TIME, ctx.household.timezone) : new Date(input.until);
  return toReminder(ctx, await snooze(ctx, input.reminderId, until), options);
}
